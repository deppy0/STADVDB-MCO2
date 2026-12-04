const { createClient } = require('@supabase/supabase-js');
require('dotenv').config();
const {
    parseISODate,
    checkUInt128gt0,
    wrapLock,
    wrapTransaction,
    insert,
    select,
    update,
    remove
} = require('./crud');
const { pools } = require('./db');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

const OPERATION_MAP = {
    insert,
    update,
    delete: remove,
};

const activeRecoveries = new Map();
const nodeStatus = { '1': true, '2': true, '3': true };
const dirtyNodes = new Set(['1', '2', '3']);

async function log({ source, target, operation, payload }) {
    console.warn('Replication missed: ', {
        source, target, operation, payload,
        log_date: new Date().toISOString(),
    });
    return { status: 200 };
}

// log start function
async function logStart(source_node) {
    const { data: log_data, error: err } = await supabase.from('recovery_logs').insert({
        record_type: 'START',
        source_node: String(source_node),
    }).select('log_id, created_at').single();

    if (err) {
        const e =  new Error(`Failed to write START log: ${err.message}`);
        e.status = 500;
        throw e;
    }
    const tx_date_part = log_data.created_at.slice(0, 10).replace(/-/g, '');
    // T-YYYYMMDD-<log_id> format for the tx_id
    const tx_id = `T-${tx_date_part}-${log_data.log_id}`;

    const { error: update_err } = await supabase.from('recovery_logs').update({ tx_id })
        .eq('log_id', log_data.log_id);

    if (update_err) {
        const e = new Error(`Failed to set tx_id on START log: ${update_err.message}`);
        e.status = 500;
        throw e;
    }
    return tx_id;
}

//Log write operation (dito pupunta yung mga actual intended change sa db)
async function logWrite(tx_id, source_node, target_node, operation, payload){
    const rows = target_node.map((target) => ({
        tx_id,
        record_type: 'WRITE',
        source_node: String(source_node),
        target_node: String(target),
        operation,
        payload,
        is_applied: false,
        //automatic yung time DEFAULT NOW() sa supabase
    }));

    const { error: err } = await supabase.from('recovery_logs').insert(rows);
    if (err) {
        const e = new Error(`Failed to write WRITE log: ${err.message}`);
        e.status = 500
        throw e;
    }
};
//log commit operation (ito yung importante sa deferred update approach)
async function logCommit(tx_id, source_node){
    const { error: err } = await supabase.from('recovery_logs').insert({
        tx_id,
        record_type: 'COMMIT',
        source_node: String(source_node),
    });
    if (err) {
        const e = new Error(`Failed to write COMMIT log: ${err.message}`);
        e.status = 500;
        throw e;
    }
} 
//log abort (ibig sabihin ignore log entries (no redo))
async function logAbort(tx_id, source_node) {
    const { error: err } = await supabase.from('recovery_logs').insert({
        tx_id,
        record_type: 'ABORT',
        source_node: String(source_node),
    });
    if (err) {
        const e = new Error(`Failed to write ABORT log: ${err.message}`);
        e.status = 500;
        throw e;
    }
    const { error: mark_err } = await supabase.from('recovery_logs')
        .update({ is_applied: true })
        .eq('tx_id', tx_id)
        .eq('record_type', 'WRITE');
    if (mark_err) {
        console.warn(`Failed to close aborted WRITE logs for ${tx_id}:`, mark_err.message);
    }
}

//dito yung pagmark ung naapply na yung log sa actual db (as per deferred update)
async function markNodeApplied(tx_id, target_node){
    const { error: err } = await supabase.from('recovery_logs').update({ 
        is_applied: true}).eq('tx_id', tx_id)
        .eq('record_type', 'WRITE')
        .eq('target_node', String(target_node));
    if (err) {
        const e = new Error(`Failed to mark node ${target_node} applied: ${err.message}`);
        e.status = 500;
        throw e;
    }
}
//dito na yung recovery algorithm
async function recoverNode(node){
    const target = String(node);

    const { data: deferredWrites, error: fetch_err} = await supabase.from('recovery_logs').select('*')
        .eq('record_type', 'WRITE')
        .eq('target_node', target)
        .eq('is_applied', false)
        .order('log_id', { ascending: true });
    
    if (fetch_err) {
        const e = new Error(`Failed to fetch recovery logs for node ${target}: ${fetch_err.message}`)
        e.status = 500;
        throw e;
    }

    if (!deferredWrites || deferredWrites.length === 0) {
        return {node: target, redone: 0, skipped_uncommitted: 0};
    }

    const txIds = [...new Set(deferredWrites.map((row) => row.tx_id))];
    const { data: commitRows, error: commit_err } = await supabase.from('recovery_logs').select('tx_id')
        .eq('record_type', 'COMMIT')
        .in('tx_id', txIds);

    if (commit_err) {
        const e = new Error(`Failed to verify commit records: ${commit_err.message}`);
        e.status = 500;
        throw e;
    }
    
    // prevent crash sa map kapag null by passing empty array
    const committedTxSet = new Set((commitRows || []).map((row) => row.tx_id));
    let redone = 0;
    let skipped_uncommitted = 0;

    for (const entry of deferredWrites) {
        if(!committedTxSet.has(entry.tx_id)) {
            skipped_uncommitted++;
            continue;
        }
        const handler = OPERATION_MAP[entry.operation];
        if (!handler) continue;
        await wrapLock(entry.payload.trans_id, async () => {
                await wrapTransaction(target, handler, {
                    ...entry.payload,
                    isRecovery: true,
                });
                await markNodeApplied(entry.tx_id, target);
        });
        redone++;
    }
    return { node: target, redone, skipped_uncommitted };
}

function startAutoRecovery(intervalMs) {
    async function pollOnce() {
        await Promise.allSettled(
            Object.entries(pools).map(async ([node, pool]) => {
                try {
                    await pool.query('SELECT 1');
                    if (!nodeStatus[node]) {
                        console.log(`Node ${node} is back online. Running automatic recovery...`);
                        nodeStatus[node] = true;
                        dirtyNodes.add(node);
                    }
                    const res = await safeRecoverNode(node);
                    if (res && res.redone > 0) {
                        console.log(`Auto-recovered Node ${node}:`, res);
                    }
                } catch (_) {
                    if (nodeStatus[node]) {
                        console.warn(`Node ${node} went offline.`);
                        nodeStatus[node] = false;
                        dirtyNodes.add(node);
                    }
                }
            })
        );
        setTimeout(pollOnce, intervalMs);
    }

    pollOnce();
}

// helper function for marking dirty nodes
function markNodeDirty(node_id) {
    dirtyNodes.add(String(node_id));
}

async function safeRecoverNode(node_id) {
    const target = String(node_id);
    if (activeRecoveries.has(target)) {
        return activeRecoveries.get(target);
    }
    const promise = (async () => {
        const res = await recoverNode(target);
        if (res.skipped_uncommitted === 0)        
            dirtyNodes.delete(target);
        return res;
    })();
    activeRecoveries.set(target, promise);
    try {
        return await promise;
    } finally {
        activeRecoveries.delete(target);
    }
}

async function ensureNodeRecovered(node_id) {
    const target = String(node_id);
    if (!dirtyNodes.has(target) && !activeRecoveries.has(target)) return;
    try {
        await safeRecoverNode(target);
    } catch (_) {
        // replicateWrite will handle this so blank
    }
}


module.exports = {
    log,
    logStart,
    logWrite,
    logCommit,
    logAbort,
    markNodeApplied,
    recoverNode,
    safeRecoverNode,
    startAutoRecovery,
    markNodeDirty,
    ensureNodeRecovered,
};
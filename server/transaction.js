const { pools, current_node } = require('./db');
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
const {
    logStart,
    logWrite,
    markNodeApplied,
    logCommit,
    logAbort,
    markNodeDirty,
    ensureNodeRecovered,
} = require('./recovery');

const SPLIT_DATE = new Date('1995-07-01').toISOString();

function getTargetFragment(trans_date) {
    const iso = parseISODate(trans_date);
    if (!iso) {
        const e = new Error('Invalid value provided for trans_date');
        e.status = 400;
        throw e;
    }
    if (iso < SPLIT_DATE)
        return '2';
    return '3';
}

async function findRecord(trans_id, origin_node = '1') {
    if (!checkUInt128gt0(trans_id)) {
        const e = new Error('Invalid trans_id provided for select');
        e.status = 400;
        throw e;
    }
    const norm_trans_id = String(trans_id);
    const str_node = String(origin_node);
    const node_list = Object.keys(pools);
    const call_sequence = node_list.includes(str_node)
        ? [str_node, ...node_list.filter((n) => n !== str_node)]
        : node_list;
    const statuses = {};
    for (const p of call_sequence) {
        try {
            const result = await wrapTransaction(p, select, { trans_id: norm_trans_id });
            if (result.status === 200) {
                return {
                    node: p,
                    ...result,
                };
            }
            statuses[p] = result.status;
        } catch (e) {
            if (e.status || !(e.fatal || e.code === 'ER_SERVER_SHUTDOWN'))
                throw e;
            statuses[p] = 503;
        }
    }
    if (statuses['1'] === 204 || (statuses['2'] === 204 && statuses['3'] === 204)) {
        const e = new Error(`Record of trans_id ${trans_id} was not found`);
        e.status = 404;
        throw e;
    }
    const e = new Error(`Cannot obtain record of trans_id ${trans_id} as service is unavailable`);
    e.status = 503;
    throw e;
}

async function replicatedWrite(type, origin_node, call_sequence, callback, success, params) {
    const tx_id = await logStart(origin_node);
    await logWrite(tx_id, origin_node, call_sequence, type, params);

    const call_results = [];
    const succeeded_nodes = [];

    for (const s of call_sequence) {
        try {
            await ensureNodeRecovered(s);
            const result = await wrapTransaction(s, callback, params);
            succeeded_nodes.push(s);
            call_results.push({
                node: s,
                ...result,
            });
        } catch (e) {
            if (e.status || !(e.fatal || e.code === 'ER_SERVER_SHUTDOWN')) {
                await logAbort(tx_id, origin_node);
                throw e;
            }
            markNodeDirty(s);
            call_results.push({
                node: s,
                status: 503,
                code: e.code,
                error: e.message,
            });
        }
    }

    const content = Object.fromEntries(
        call_results.map(({ node, ...etc }) => [node, etc])
    );

    if (succeeded_nodes.length > 0) {
        for (const node of succeeded_nodes) {
            await markNodeApplied(tx_id, node);
        }
        await logCommit(tx_id, origin_node);
        if (call_results.every((t) => !t.error)) {
            return {
                status: success,
                content,
            };
        }
        return {
            status: 207,
            content,
        };
    }
    
    await logAbort(tx_id, origin_node);
    const e = new Error(`Cannot perform ${type} because service is unavailable`);
    e.status = 503;
    throw e;
}

async function makeTransaction(type, data = {}, origin_node = current_node) {
    if (typeof type !== 'string' || !['insert', 'update', 'delete', 'select'].includes(type)) {
        const e = new Error('Invalid transaction type');
        e.status = 400;
        throw e;
    }
    const str_node = String(origin_node);
    if (!Object.keys(pools).includes(str_node)) {
        const e = new Error(`Specified origin node '${str_node}' cannot be found in the pool`);
        e.status = 404;
        throw e;
    }
    if (!data || typeof data !== 'object') {
        const e = new Error('Specified \'data\' is not an object');
        e.status = 400;
        throw e;
    }
    switch (type) {
        case 'insert': {
            if (data.trans_id != null && !checkUInt128gt0(data.trans_id)) {
                const e = new Error('Invalid trans_id provided for insert');
                e.status = 400;
                throw e;
            }
            const target_fragment = getTargetFragment(data.trans_date);
            const call_sequence = ['1', target_fragment];
            const assigned_id = data.trans_id != null
                ? String(data.trans_id)
                : BigInt(`0x${crypto.randomUUID().replace(/-/g, '')}`).toString();
            const norm_trans_date = parseISODate(data.trans_date).slice(0, 10);
            return wrapLock(assigned_id, () => {
                return replicatedWrite(type, str_node, call_sequence, insert, 201, {
                    trans_id: assigned_id,
                    account_id: data.account_id,
                    trans_date: norm_trans_date,
                    amount: data.amount,
                    balance: data.balance
                });
            });
        }
        case 'select': {
            return findRecord(data.trans_id, str_node);
        }
        case 'update': {
            if (!checkUInt128gt0(data.trans_id)) {
                const e = new Error('Invalid trans_id provided for update');
                e.status = 400;
                throw e;
            }
            const norm_trans_id = String(data.trans_id);
            const record = await findRecord(norm_trans_id, str_node);
            const target_fragment = getTargetFragment(record.content[0].trans_date);
            const call_sequence = ['1', target_fragment];
            await Promise.all(call_sequence.map((n) => ensureNodeRecovered(n)));
            return wrapLock(norm_trans_id, async () => {
                const record = await findRecord(norm_trans_id, str_node);
                const target_fragment = getTargetFragment(record.content[0].trans_date);
                const call_sequence = ['1', target_fragment];
                return replicatedWrite(type, str_node, call_sequence, update, 200, {
                    trans_id: norm_trans_id,
                    target_column: data.target_column,
                    set_value: data.set_value,
                });
            });
        }
        case 'delete': {
            if (!checkUInt128gt0(data.trans_id)) {
                const e = new Error('Invalid trans_id provided for delete');
                e.status = 400;
                throw e;
            }
            const norm_trans_id = String(data.trans_id);
            const record = await findRecord(norm_trans_id, str_node);
            const target_fragment = getTargetFragment(record.content[0].trans_date);
            const call_sequence = ['1', target_fragment];
            await Promise.all(call_sequence.map((n) => ensureNodeRecovered(n)));
            return wrapLock(norm_trans_id, async () => {
                const record = await findRecord(norm_trans_id, str_node);
                const target_fragment = getTargetFragment(record.content[0].trans_date);
                const call_sequence = ['1', target_fragment];
                return replicatedWrite(type, str_node, call_sequence, remove, 200, {
                    trans_id: norm_trans_id,
                });
            });
        }
    }
}

module.exports.makeTransaction = makeTransaction;
const crypto = require('node:crypto');
const { pools, current_node } = require('./db');
const { log } = require('./recovery');
const ISOLATION_LEVEL = 'REPEATABLE READ';
const SPLIT_DATE = new Date('1995-07-01').toISOString();

function parseISODate(dt) {
    if (!dt)
        return null;
    const date = new Date(dt);
    return isNaN(date.getTime()) ? null : date.toISOString();
}

const MAX_UINT128 = (1n << 128n) - 1n;
function checkUInt128gt0(n) {
    if (typeof n === 'bigint')
        return n > 0n && n <= MAX_UINT128;
    if (typeof n === 'number')
        return Number.isSafeInteger(n) && n > 0;
    if (typeof n === 'string')
        return /^[1-9][0-9]{0,38}$/.test(n) && BigInt(n) <= MAX_UINT128;
    return false;
}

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

async function insert(connection, { account_id, trans_date, amount, balance, trans_id = null }) {
    if (!connection || typeof connection.query !== 'function') {
        const e = new Error('Invalid connection parameter for insert');
        e.status = 400;
        throw e;
    }
    const parsed_date = parseISODate(trans_date);
    if (!Number.isInteger(account_id) || !parsed_date
        || typeof amount !== 'number' || typeof balance !== 'number'
        || !Number.isFinite(amount) || !Number.isFinite(balance)) {
        const e = new Error('Invalid general parameters provided for insert');
        e.status = 400;
        throw e;
    }
    if (account_id <= 0) {
        const e = new Error('Invalid account_id provided for insert');
        e.status = 400;
        throw e;
    }
    if (trans_id != null && !checkUInt128gt0(trans_id)) {
        const e = new Error('Invalid trans_id provided for insert');
        e.status = 400;
        throw e;
    }
    try {
        const norm_trans_date = parsed_date.slice(0, 10);
        if (trans_id) {
            const norm_trans_id = String(trans_id);
            const [insert_result] = await connection.execute(
                `INSERT INTO trans_fact (trans_id, account_id, trans_date, amount, balance)
                    VALUES (?, ?, ?, ?, ?);`,
                [norm_trans_id, account_id, norm_trans_date, amount, balance]
            );
            return {
                status: 201,
                content: {
                    assigned_pk: norm_trans_id,
                    ...insert_result,
                },
            };
        } else {
            const uuid = crypto.randomUUIDv7();
            const new_trans_id = BigInt(`0x${uuid.replace(/-/g, '')}`).toString();
            const [insert_result] = await connection.execute(
                `INSERT INTO trans_fact (trans_id, account_id, trans_date, amount, balance)
                    VALUES (?, ?, ?, ?, ?);`,
                [new_trans_id, account_id, norm_trans_date, amount, balance]
            );
            return {
                status: 201,
                content: {
                    assigned_pk: new_trans_id,
                    ...insert_result,
                },
            };
        }
    } catch (e) {
        if (e.code === 'ER_DUP_ENTRY') {
            const ex = new Error(`An entry with trans_id of ${trans_id} already exists`);
            ex.status = 409;
            throw ex;
        }
        if (e.status)
            throw e;
        const ex = new Error(`Unable to perform insert operation - ${e.message}`);
        ex.status = e.status;
        ex.code = e.code;
        ex.errno = e.errno;
        ex.fatal = e.fatal;
        ex.stack = e.stack;
        throw ex;
    }
}

async function update(connection, { trans_id, target_column, set_value }) {
    if (!connection || typeof connection.query !== 'function') {
        const e = new Error('Invalid connection parameter for update');
        e.status = 400;
        throw e;
    }
    if (!checkUInt128gt0(trans_id)) {
        const e = new Error('Invalid trans_id provided for update');
        e.status = 400;
        throw e;
    }
    if (typeof target_column !== 'string') {
        const e = new Error('Invalid target column provided for update');
        e.status = 400;
        throw e;
    }
    if (target_column === 'trans_id' || target_column === 'trans_date') {
        const e = new Error('trans_id and trans_date are inaccessible for updates');
        e.status = 403;
        throw e;
    }
    if (target_column === 'account_id' && (!Number.isInteger(set_value) || set_value <= 0)) {
        const e = new Error(`Invalid ${target_column} provided for update`);
        e.status = 400;
        throw e;
    }
    if ((target_column === 'amount' || target_column === 'balance')
        && (typeof set_value !== 'number' || !Number.isFinite(set_value))) {
        const e = new Error(`Invalid ${target_column} provided for update`);
        e.status = 400;
        throw e;
    }
    if (!['trans_id', 'account_id', 'trans_date', 'amount', 'balance'].includes(target_column)) {
        const e = new Error('Invalid target column provided for update');
        e.status = 400;
        throw e;
    }
    const norm_trans_id = String(trans_id);
    try {
        const [rows] = await connection.execute(
            `SELECT * FROM trans_fact WHERE trans_id = ? FOR UPDATE;`,
            [norm_trans_id]
        );
        if (rows.length === 0) {
            const e = new Error('Unable to perform update as trans_id points to a non-existent row');
            e.status = 404;
            throw e;
        }
        const [update_result] = await connection.execute(
            `UPDATE trans_fact SET ${target_column} = ? WHERE trans_id = ?;`,
            [set_value, norm_trans_id]
        );
        return {
            status: 200,
            content: update_result,
        };
    } catch (e) {
        if (e.status)
            throw e;
        const ex = new Error(`Unable to perform update operation on ${norm_trans_id} - ${e.message}`);
        ex.status = e.status;
        ex.code = e.code;
        ex.errno = e.errno;
        ex.fatal = e.fatal;
        ex.stack = e.stack;
        throw ex;
    }
}

async function remove(connection, { trans_id }) {
    if (!connection || typeof connection.query !== 'function') {
        const e = new Error('Invalid connection parameter for delete');
        e.status = 400;
        throw e;
    }
    if (!checkUInt128gt0(trans_id)) {
        const e = new Error('Invalid trans_id provided for delete');
        e.status = 400;
        throw e;
    }
    const norm_trans_id = String(trans_id);
    try {
        const [rows] = await connection.execute(
            `SELECT * FROM trans_fact WHERE trans_id = ? FOR UPDATE;`,
            [norm_trans_id]
        );
        if (rows.length === 0) {
            const e = new Error('Unable to perform delete as trans_id points to a non-existent row');
            e.status = 404;
            throw e;
        }
        const [delete_result] = await connection.execute(
            `DELETE FROM trans_fact WHERE trans_id = ?;`,
            [norm_trans_id]
        );
        return {
            status: 200,
            content: delete_result,
        };
    } catch (e) {
        if (e.status)
            throw e;
        const ex = new Error(`Unable to perform delete operation on ${norm_trans_id} - ${e.message}`);
        ex.status = e.status;
        ex.code = e.code;
        ex.errno = e.errno;
        ex.fatal = e.fatal;
        ex.stack = e.stack;
        throw ex;
    }
}

async function select(connection, { trans_id }) {
    if (!connection || typeof connection.query !== 'function') {
        const e = new Error('Invalid connection parameter for select');
        e.status = 400;
        throw e;
    }
    if (!checkUInt128gt0(trans_id)) {
        const e = new Error('Invalid trans_id provided for select');
        e.status = 400;
        throw e;
    }
    const norm_trans_id = String(trans_id);
    try {
        const [select_result] = await connection.execute(
            `SELECT * FROM trans_fact WHERE trans_id = ? LIMIT 1;`,
            [norm_trans_id]
        );
        return select_result.length > 0
            ? { status: 200, content: select_result, }
            : { status: 204 };
    } catch (e) {
        const ex = new Error(`Unable to perform select operation on ${norm_trans_id} - ${e.message}`);
        ex.status = e.status;
        ex.code = e.code;
        ex.errno = e.errno;
        ex.fatal = e.fatal;
        ex.stack = e.stack;
        throw ex;
    }
}

async function wrapTransaction(node, callback, params = {}) {
    const node_key = String(node);
    if (!Object.keys(pools).includes(node_key)) {
        const e = new Error('parameter \'node\' is not an existing node in the pool');
        e.status = 400;
        throw e;
    }
    if (!callback || typeof callback !== 'function') {
        const e = new Error('parameter \'callback\' is not a function');
        e.status = 400;
        throw e;
    }
    if (!params || typeof params !== 'object') {
        const e = new Error('parameter \'params\' is not an object');
        e.status = 400;
        throw e;
    }
    let connection;
    try {
        connection = await pools[node_key].getConnection();
        await connection.query(`SET TRANSACTION ISOLATION LEVEL ${ISOLATION_LEVEL};`);
        await connection.beginTransaction();
        const result = await callback(connection, params);
        await connection.commit();
        return result;
    } catch (e) {
        try {
            if (connection && typeof connection.rollback === 'function')
                await connection.rollback();
        } catch (_) {}
        if (e.status)
            throw e;
        const ex = new Error(`An error occurred during transaction and was rolled back - ${e.message}`);
        ex.status = e.status;
        ex.code = e.code;
        ex.errno = e.errno;
        ex.fatal = e.fatal;
        ex.stack = e.stack;
        throw ex;
    } finally {
        if (connection && typeof connection.release === 'function')
            connection.release();
    }
}

async function findRecord(trans_id, origin_node = '1') {
    if (!checkUInt128gt0(data.trans_id)) {
        const e = new Error('Invalid trans_id provided for delete');
        e.status = 400;
        throw e;
    }
    const norm_trans_id = String(data.trans_id);
    const str_node = String(origin_node);
    const node_list = Object.keys(pools);
    const call_sequence = node_list.includes(str_node)
        ? [str_node, ...node_list.filter((n) => n !== str_node)]
        : node_list;
    const statuses = {};
    for (const p of call_sequence) {
        try {
            const result = await wrapTransaction(p, select, { trans_id });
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

async function replicatedWrite(type, call_sequence, callback, success, params) {
    const call_results = [];
    let successful_node = null;
    let failed_node = null;
    for (const s of call_sequence) {
        try {
            const result = await wrapTransaction(s, callback, params);
            successful_node ??= s;
            call_results.push({
                node: s,
                ...result,
            });
        } catch (e) {
            if (e.status || !(e.fatal || e.code === 'ER_SERVER_SHUTDOWN'))
                throw e;
            failed_node ??= s;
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
    if (call_results.every((t) => !t.error)) {
        return {
            status: success,
            content,
        }
    }
    if (!call_results.every((t) => t.error)) {
        await log({
            source: successful_node,
            target: failed_node,
            operation: type,
            payload: params,
        });
        return {
            status: 207,
            content,
        }
    }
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
        const e = new Error(`Specified origin node \'${str_node}\' cannot be found in the pool`);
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
            const call_sequence = str_node === '1'
                ? ['1', target_fragment]
                : [target_fragment, '1'];
            const assigned_id = data.trans_id != null
                ? String(data.trans_id)
                : BigInt(`0x${crypto.randomUUIDv7().replace(/-/g, '')}`).toString();
            const norm_trans_date = parseISODate(data.trans_date).slice(0, 10);
            return replicatedWrite(type, call_sequence, insert, 201, {
                trans_id: assigned_id,
                account_id: data.account_id,
                trans_date: norm_trans_date,
                amount: data.amount,
                balance: data.balance,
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
            const record = await findRecord(norm_trans_id);
            const target_fragment = getTargetFragment(record.content[0].trans_date);
            const call_sequence = str_node === '1'
                ? ['1', target_fragment]
                : [target_fragment, '1'];
            return replicatedWrite(type, call_sequence, update, 200, {
                trans_id: norm_trans_id,
                target_column: data.target_column,
                set_value: data.set_value,
            });
        }
        case 'delete': {
            if (!checkUInt128gt0(data.trans_id)) {
                const e = new Error('Invalid trans_id provided for delete');
                e.status = 400;
                throw e;
            }
            const norm_trans_id = String(data.trans_id);
            const record = await findRecord(norm_trans_id);
            const target_fragment = getTargetFragment(record.content[0].trans_date);
            const call_sequence = str_node === '1'
                ? ['1', target_fragment]
                : [target_fragment, '1'];
            return replicatedWrite(type, call_sequence, remove, 200, { trans_id: norm_trans_id, });
        }
    }
}

module.exports.makeTransaction = makeTransaction;

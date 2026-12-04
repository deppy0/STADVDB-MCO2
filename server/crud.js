const { pools } = require('./db');
const MAX_UINT128 = (1n << 128n) - 1n;
const ISOLATION_LEVEL = 'REPEATABLE READ';
const locks = new Map();

function parseISODate(dt) {
    if (!dt)
        return null;
    const date = new Date(dt);
    return isNaN(date.getTime()) ? null : date.toISOString();
}

function checkUInt128gt0(n) {
    if (typeof n === 'bigint')
        return n > 0n && n <= MAX_UINT128;
    if (typeof n === 'number')
        return Number.isSafeInteger(n) && n > 0;
    if (typeof n === 'string')
        return /^[1-9][0-9]{0,38}$/.test(n) && BigInt(n) <= MAX_UINT128;
    return false;
}

async function insert(connection, { account_id, trans_date, amount, balance, trans_id = null, isRecovery = false }) {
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
            const uuid = crypto.randomUUID();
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
            if (isRecovery) {
                return {
                    status: 200,
                    content: {
                        assigned_pk: trans_id != null ? String(trans_id) : null,
                        already_applied: true,
                    },
                };
            }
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

async function update(connection, { trans_id, target_column, set_value, isRecovery = false }) {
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
            if (isRecovery) {
                return {
                    status: 200,
                    content: { already_applied: true },
                };
            }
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

async function remove(connection, { trans_id, isRecovery = false }) {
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
            if (isRecovery) {
                return {
                    status: 200,
                    content: { already_applied: true },
                };
            }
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

async function wrapLock(trans_id, funct) {
    const tid = String(trans_id);
    const previous_lock = locks.get(tid) ?? Promise.resolve();
    let release = null;
    const current_lock = new Promise((res) => release = res);
    const tail = previous_lock.then(() => current_lock);
    locks.set(tid, tail);
    await previous_lock;
    try {
        return await funct();
    } finally {
        release();
        if (locks.get(tid) === tail)
            locks.delete(tid);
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

module.exports = {
    parseISODate,
    checkUInt128gt0,
    wrapLock,
    wrapTransaction,
    insert,
    select,
    update,
    remove
};

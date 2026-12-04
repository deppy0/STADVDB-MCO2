const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const fs = require('fs');
const express = require('express');
const cors = require('cors');
const { pools, current_node } = require('./db');
const { makeTransaction } = require('./transaction');
const { safeRecoverNode, startAutoRecovery } = require('./recovery');

const app = express();
app.use(cors());
app.use(express.json());

function isConnectionError(e) {
    return Boolean(e?.fatal || e?.code === 'ER_SERVER_SHUTDOWN');
}

function sendErr(res, err) {
    const status = err.status || 500;
    res.status(status).json({
        error: err.message || 'Internal server error',
        ...(err.code ? { code: err.code } : {}),
    });
}

function getOriginNode(req) {
    const raw = req.body?.origin_node ?? req.query?.origin_node;
    return raw !== null && raw !== undefined && raw !== '' ? raw : current_node;
}

function makeSelect(req_query, offset, limit) {
    const params = [];
    let select_clause = '*';
    const {
        select_column,
        table,
        search_column,
        search_query,
        order_column,
        descending
    } = req_query || {};
    if (typeof select_column === 'string' && select_column.length > 0) {
        select_clause = '??';
        params.push(select_column.split(','));
    }
    params.push(table || 'trans_fact');
    let where_clause = '';
    if (search_column != null && search_query != null && search_column !== '') {
        where_clause = 'WHERE ?? LIKE ?';
        params.push(search_column, search_query);
    }
    let order_cols = [];
    let isDescending = false;
    let order_by_clause = '';
    if (typeof order_column === 'string' && order_column.length > 0) {
        order_cols = order_column.split(',').map((c) => c.trim()).filter(Boolean);
        isDescending = descending === 'true';
        const direction = isDescending ? 'DESC' : 'ASC';
        if (order_cols.length > 0) {
            order_by_clause = `ORDER BY ${order_cols.map(() => `?? ${direction}`).join(', ')}`;
            params.push(...order_cols);
        }
    }
    params.push(offset, limit);
    const select = `
        SELECT ${select_clause}
        FROM ??
        ${where_clause}
        ${order_by_clause}
        LIMIT ?, ?
    `;
    return { select, params, order_cols, descending: isDescending };
}

function compareValues(a, b) {
    if (a == null && b == null)
        return 0;
    if (a == null)
        return -1;
    if (b == null)
        return 1;
    if (a instanceof Date && b instanceof Date)
        return a.getTime() - b.getTime();
    const str = [String(a).trim(), String(b).trim()];
    const re_number = /^-?[0-9]+$/;
    if (re_number.test(str[0]) && re_number.test(str[1])) {
        const big = [BigInt(str[0]), BigInt(str[1])];
        return big[0] < big[1] ? -1 : big[0] > big[1] ? 1 : 0;
    }
    const num = [Number(a), Number(b)];
    if (!Number.isNaN(num[0]) && !Number.isNaN(num[1]) && str[0] !== '' && str[1] !== '')
        return num[0] - num[1];
    return str[0].localeCompare(str[1]);
}

function combineRows(rows, order_cols, descending) {
    if (order_cols.length === 0)
        return rows;
    const sort_dir = descending ? -1 : 1;
    return rows.sort((a, b) => {
        for (const c of order_cols) {
            const comparison = compareValues(a[c], b[c]);
            if (comparison !== 0)
                return comparison * sort_dir;
        }
        return 0;
    });
}

app.get('/api/health', async (req, res) => {
    async function checkNode(pools, node) {
        try {
            await pools[node].query('SELECT 1');
            return [node, { reached: true, }];
        } catch (e) {
            return [node, {
                reached: false,
                error: `${e.code} - ${e.message}`,
            }];
        }
    }
    const health_checks = [];
    for (const node in pools)
        health_checks.push(checkNode(pools, node));
    const node_status = Object.fromEntries(await Promise.all(health_checks));
    res.json({ current_node, node_status, });
});

app.get('/api/records', async (req, res) => {
    const target_page = Math.max(1, Math.floor(Number(req.query.page) || 1));
    const PER_PAGE = 50;
    const OFFSET = PER_PAGE * (target_page - 1);
    if (req.query.node !== undefined && req.query.node !== '') {
        const target_node = req.query.node;
        if (!pools[target_node])
            return res.status(400).json({ error: `${target_node} is not a node in the pool` });
        try {
            const { select, params } = makeSelect(req.query, OFFSET, PER_PAGE);
            const [rows] = await pools[target_node].query(select, params);
            return res.json({ node: target_node, count: rows.length, data: rows });
        } catch (e) {
            const status = isConnectionError(e) ? 503 : 500;
            return res.status(status).json({ error: `${e.code} - ${e.message}` });
        }
    }
    try {
        const { select, params } = makeSelect(req.query, OFFSET, PER_PAGE);
        const [rows] = await pools['1'].query(select, params);
        return res.json({
            mode: 'user',
            sources: ['1'],
            partial: false,
            page: target_page,
            count: rows.length,
            data: rows,
        });
    } catch (e) {
        if (!isConnectionError(e))
            return res.status(500).json({ error: `${e.code} - ${e.message}` });
    }
    const { select, params, order_cols, descending } = makeSelect(req.query, 0, OFFSET + PER_PAGE);
    const fragments = ['2', '3'];
    const promise = await Promise.allSettled(fragments.map((node) => pools[node].query(select, params)));
    const all_rows = [];
    const sources = [];
    for (let i = 0; i < fragments.length; i++) {
        const result = promise[i];
        if (result.status === 'fulfilled') {
            const [rows] = result.value;
            all_rows.push(...rows);
            sources.push(fragments[i]);
        } else if (!isConnectionError(result.reason)) {
            const e = result.reason;
            return res.status(500).json({ error: `${e.code} - ${e.message}` });
        }
    }
    if (sources.length === 0)
        return res.status(503).json({ error: 'Service is currently unavailable.' });
    const combined = combineRows(all_rows, order_cols, descending);
    const pages = combined.slice(OFFSET, OFFSET + PER_PAGE);
    const partial = sources.length < fragments.length;
    return res.status(partial ? 207 : 200).json({
        mode: 'user',
        sources,
        partial,
        page: target_page,
        count: pages.length,
        data: pages,
    });
});

app.get('/api/records/:trans_id', async (req, res) => {
    try {
        const result = await makeTransaction(
            'select',
            { trans_id: req.params.trans_id },
            getOriginNode(req)
        );
        res.status(result.status).json(result);
    } catch (err) {
        sendErr(res, err);
    }
});

app.post('/api/records/', async (req, res) => {
    try {
        const {
            trans_id,
            account_id,
            trans_date,
            amount,
            balance
        } = req.body || {};
        const result = await makeTransaction(
            'insert',
            { trans_id, account_id, trans_date, amount, balance },
            getOriginNode(req)
        );
        res.status(result.status).json(result);
    } catch (err) {
        sendErr(res, err);
    }
});

app.put('/api/records/:trans_id', async (req, res) => {
    try {
        const { target_column, set_value } = req.body || {};
        const result = await makeTransaction(
            'update',
            { trans_id: req.params.trans_id, target_column, set_value },
            getOriginNode(req)
        );
        res.status(result.status).json(result);
    } catch (err) {
        sendErr(res, err);
    }
});

app.delete('/api/records/:trans_id', async (req, res) => {
    try {
        const result = await makeTransaction(
            'delete',
            { trans_id: req.params.trans_id },
            getOriginNode(req)
        );
        res.status(result.status).json(result);
    } catch (err) {
        sendErr(res, err);
    }
});

app.post('/api/recover/:node', async (req, res) => {
    try {
        if (req.params.node == null || req.params.node === '' || !pools[req.params.node])
            return res.status(400).json({ error: 'Node not found in pool' });
        const result = await safeRecoverNode(req.params.node);
        res.status(200).json(result || { message: 'Recovery already in progress' });
    } catch (err) {
        sendErr(res, err);
    }
});

const dist = path.join(__dirname, '..', 'dist');
if (fs.existsSync(dist)) {
    app.use(express.static(dist));
    app.use((req, res, next) => {
        if (req.method !== 'GET' || req.path.startsWith('/api'))
            return next();
        res.sendFile(path.join(dist, 'index.html'));
    })
}

const PORT = process.env.PORT || 9217;
app.listen(PORT, () => {
    console.log(`Node #${current_node} running on PORT ${PORT}`);
    startAutoRecovery(5000);
});

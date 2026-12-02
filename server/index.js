require('dotenv').config();

const express = require('express');
const cors = require('cors');
const { pools, current_node } = require('./db');
const { makeTransaction } = require('./transaction')

const app = express();
app.use(cors());
app.use(express.json());

function getOriginNode(req) {
    const raw = req.body?.origin_node ?? req.query?.origin_node;
    return raw !== null && raw !== undefined && raw !== '' ? raw : current_node;
}

function sendErr(res, err) {
    const status = err.status || 500;
    res.status(status).json({
        error: err.message || 'Internal server error',
        ...(err.code ? { code: err.code } : {}),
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

app.get('/api/records', async(req, res) => {
    const target_node = Number(req.query.node) || current_node;
    const target_page = Math.max(1, Math.floor(Number(req.query.page) || 1));
    const PER_PAGE = 50;
    const OFFSET = PER_PAGE * (target_page - 1);
    if (!pools[target_node])
        return res.status(400).json({ error: `node not found` });
    try {
        const params = [];
        let select_clause = '*';
        if (typeof req.query.select_column === 'string' && req.query.select_column.length > 0) {
            select_clause = '??';
            params.push(req.query.select_column.split(','));
        }
        params.push(req.query.table || 'trans_fact');
        let where_clause = '';
        if (req.query.search_column != null && req.query.search_query != null) {
            where_clause = 'WHERE ?? LIKE ?'
            params.push(req.query.search_column, req.query.search_query);
        }
        let order_by_clause = '';
        if (typeof req.query.order_column === 'string' && req.query.order_column.length > 0) {
            const cols = req.query.order_column.split(',');
            const direction = req.query.descending === 'true' ? ' DESC' : '';
            order_by_clause = `ORDER BY ${cols.map(() => `?? ${direction}`).join(', ')}`;
            params.push(...cols);
        }
        params.push(OFFSET, PER_PAGE);
        const query = `SELECT ${select_clause} FROM ?? ${where_clause} ${order_by_clause} LIMIT ?, ?`
        const [rows] = await pools[target_node].query(query, params);
        res.json({ node: target_node, count: rows.length, data: rows, });
    } catch (e) {
        res.status(500).json({ error: `${e.code} - ${e.message}` });
    }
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

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Node #${current_node} running on PORT ${PORT}`);
});

require('dotenv').config();

const express = require('express');
const cors = require('cors');
const { pools, current_node } = require('./db');

const app = express();
app.use(cors());
app.use(express.json());

const table_layout = {
    trans_fact: {
        pk: 'trans_id',
        columns: ['trans_id', 'account_id', 'trans_date', 'amount', 'balance'],
    }
};

function getTargetNode(req) {
    const node = Number(req.query.node ?? req.body?.node) || current_node;
    return pools[node] ? node : null;
}

function getTableLayout(req) {
    const table = req.query.table || req.body?.table;
    const pk = req.query.pk || req.body?.pk || 'trans_id';
    if (!table || typeof table !== 'string')
        return null;
    if (Object.keys(table_layout).length > 0 && !table_layout[table])
        return null;
    return {
        table,
        pk: table_layout[table].pk || pk,
        columns: table_layout[table].columns || null,
    };
}

async function wrapTransaction(node, callback, isolationLevel = 'REPEATABLE READ') {
    const connection = await pools[node].getConnection();
    try {
        if (isolationLevel) await connection.query(`SET TRANSACTION ISOLATION LEVEL ${isolationLevel}`);
        await connection.beginTransaction();
        const result = await callback(connection);
        await connection.commit();
        return result;
    } catch (e) {
        await connection.rollback();
        throw e;
    } finally {
        connection.release();
    }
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
        params.push(req.query.table);
        let where_clause = '';
        if (req.query.search_column != null && req.query.search_query != null) {
            where_clause = 'WHERE ?? LIKE ?'
            params.push(req.query.search_column, req.query.search_query);
        }
        let order_by_clause = '';
        if (typeof req.query.order_column === 'string' && req.query.order_column.length > 0) {
            const cols = req.query.order_column.split(',');
            const direction = req.query.descending ? ' DESC' : '';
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

app.get('/api/records/:id', async (req, res) => {
    const target_node = getTargetNode(req);
    const layout = getTableLayout(req);
    if (!target_node)
        return res.status(400).json({ error: 'Node not found' });
    if (!layout)
        return res.status(400).json({ error: 'Invalid table' });
    try {
        const [rows] = await pools[target_node].query('SELECT * FROM ?? WHERE ?? = ? LIMIT 1',
            [layout.table, layout.pk, req.params.id]);
        if (rows.length === 0)
            res.status(404).json({ error: 'Record not found' });
        res.json({ node: target_node, data: rows[0] });
    } catch (e) {
        res.status(500).json({ error: `${e.code} - ${e.message}` });
    }
});

app.post('/api/records', async (req, res) => {
    const target_node = getTargetNode(req);
    const layout = getTableLayout(req);
    const payload = req.body?.data;
    if (!target_node)
        return res.status(400).json({ error: 'Node not found' });
    if (!layout)
        return res.status(400).json({ error: 'Invalid table' });
    if (!payload || typeof payload !== 'object' || Object.keys(payload).length === 0)
        return res.status(400).json({ error: 'Malformed payload' });
    const keys = layout.columns
        ? Object.keys(payload).filter((k) => layout.columns.includes(k))
        : Object.keys(payload);
    if (keys.length === 0)
        return res.status(400).json({ error: 'Malformed payload' });
    const values = keys.map((k) => payload[k]);
    try {
        const result = await wrapTransaction(target_node, async (c) => {
            const [insert_result] = await c.query('INSERT INTO ?? (??) VALUES (?)',
                [layout.table, keys, values]);
            return insert_result;
        });
        return res.status(201).json({
            node: target_node,
            record_id: result.insertId,
            rows_affected: result.affectedRows,
            data: payload,
        });
    } catch (e) {
        res.status(500).json({ error: `${e.code} - ${e.message}` });
    }
});

app.put('/api/records/:id', async (req, res) => {
    const target_node = getTargetNode(req);
    const layout = getTableLayout(req);
    const payload = req.body?.data;
    if (!target_node)
        return res.status(400).json({ error: 'Node not found' });
    if (!layout)
        return res.status(400).json({ error: 'Invalid table' });
    if (!payload || typeof payload !== 'object' || Object.keys(payload).length === 0)
        return res.status(400).json({ error: 'Malformed payload' });
    const keys = Object.keys(payload).filter((k) => {
        if (k === layout.pk)
            return false;
        return layout.columns ? layout.columns.includes(k) : true;
    });
    if (keys.length === 0)
        return res.status(400).json({ error: 'Malformed payload' });
    const set_clause = keys.map(() => '?? = ?').join(', ');
    const set_params = keys.flatMap((k) => [k, payload[k]]);
    try {
        const result = await wrapTransaction(target_node, async (conn) => {
            const [locked_row] = await conn.query('SELECT * FROM ?? WHERE ?? = ? FOR UPDATE',
                [layout.table, layout.pk, req.params.id]);
            if (locked_row.length === 0)
                return null;
            const [update_result] = await conn.query(`UPDATE ?? SET ${set_clause} WHERE ?? = ?`,
                [layout.table, ...set_params, layout.pk, req.params.id]);
            return update_result;
        });
        if (!result)
            return res.status(404).json({ error: 'Record not found' });
        res.json({
            node: target_node,
            id: req.params.id,
            rows_affected: result.affectedRows,
            rows_changed: result.changedRows,
        });
    } catch (e) {
        res.status(500).json({ error: `${e.code} - ${e.message}` });
    }
});

app.delete('/api/records/:id', async (req, res) => {
    const target_node = getTargetNode(req);
    const layout = getTableLayout(req);
    if (!target_node)
        return res.status(400).json({ error: 'Node not found' });
    if (!layout)
        return res.status(400).json({ error: 'Invalid table' });
    try {
        const result = await wrapTransaction(target_node, async (conn) => {
            const [delete_result] = await conn.query('DELETE FROM ?? WHERE ?? = ?',
                [layout.table, layout.pk, req.params.id]);
            return delete_result;
        });
        if (result.affectedRows === 0)
            return res.status(404).json({ error: 'Record not found' });
        res.json({
            node: target_node,
            id: req.params.id,
            rows_affected: result.affectedRows,
        });
    } catch (e) {
        res.status(500).json({ error: `${e.code} - ${e.message}` });
    }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Node #${current_node} running on PORT ${PORT}`);
});

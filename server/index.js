require('dotenv').config();

const express = require('express');
const cors = require('cors');
const { pools, current_node } = require('./db');

const app = express();
app.use(cors());
app.use(express.json());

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
        if (typeof req.query.select_column === 'string' && req.query.select_column.length > 0)
            select_clause = '??';
        params.push(req.query.table);
        let where_clause = '';
        if (req.query.search_column != null && req.query.search_query != null) {
            where_clause = 'WHERE ?? = ?'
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
        /*
		let query, params;
		const order_by_clause = req.query.order_column != null
			? `ORDER BY ${req.query.order_column.split(',')}${req.query.descending ? ' DESC' : ''}` : 'ORDER BY NULL';
        const where_clause = req.query.search_column != null && req.query.search_query != null
            ? 'WHERE ?? = ?' : 'WHERE ? = ?';
		if (req.query.select_column != null && req.query.select_column.length > 0) {
			query = `SELECT ?? FROM ?? ${where_clause} ${order_by_clause} LIMIT ?, ?`;
			params = [
				req.query.select_column,
                req.query.table,
                req.query.search_column != null && req.query.search_query != null
                    ? req.query.search_column : 1,
                req.query.search_column != null && req.query.search_query != null
                    ? req.query.search_query : 1,
                OFFSET,
                PER_PAGE
            ];
		} else {
			query = `SELECT * FROM ?? ${where_clause} ${order_by_clause} LIMIT ?, ?`;
			params = [
                req.query.table,
                req.query.search_column != null && req.query.search_query != null
                    ? req.query.search_column : 1,
                req.query.search_column != null && req.query.search_query != null
                    ? req.query.search_query : 1,
                OFFSET,
                PER_PAGE,
            ];
		}
        const [rows] = await pools[target_node].query(query, params);
        res.json({ node: target_node, count: rows.length, data: rows, });
        */
    } catch (e) {
        res.status(500).json({ error: `${e.code} - ${e.message}` });
    }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Node #${current_node} running on PORT ${PORT}`);
});

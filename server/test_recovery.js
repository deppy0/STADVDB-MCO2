const { pools } = require('./db');
const {
    logStart,
    logWrite,
    logCommit,
    recoverNode,
} = require('./recovery');

async function runTest() {
    try {
        // 1. Simulate a committed transaction (Case #1 -> Case #2)
        const tx1 = await logStart('2');
        await logWrite(tx1, '2', ['1', '2'], 'insert', {
            trans_id: '999999001',
            account_id: 1,
            trans_date: '1994-05-15',
            amount: 250,
            balance: 1250,
        });
        await logCommit(tx1, '2');
        console.log('Logged committed tx:', tx1);

        // 2. Simulate a crashed transaction before COMMIT (No Redo)
        const tx2 = await logStart('2');
        await logWrite(tx2, '2', ['1', '2'], 'insert', {
            trans_id: '999999002',
            account_id: 1,
            trans_date: '1994-05-15',
            amount: 500,
            balance: 1750,
        });
        console.log('Logged uncommitted tx:', tx2);

        // 3. Run recovery on Node 1
        const result = await recoverNode('1');
        console.log('Recovery result for Node 1:', result);
        // Expected: { node: '1', redone: 1, skipped_uncommitted: 1 }
    } catch (err) {
        console.error('Test failed:', err);
    } finally {
        // Close MySQL pools so the script exits
        await Promise.all(Object.values(pools).map((pool) => pool.end()));
    }
}

runTest();
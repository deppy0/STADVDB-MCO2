import '../App.css';

export default function Topbar({ NodeInfo, SyncCount = 0, PingState = true, onPingHealth }) {
    const NodeStatusBadges = () => {
        const statuses = [];
        for (const [n, c] of Object.entries(NodeInfo.node_status || {})) { 
            const badgeColor = c.reached ? 'bg-emerald-400' : 'bg-red-400';
            statuses.push(
                <div key={n} className={`badge-small text-white ${badgeColor}`}>
                    Node {n}
                </div>
            );
        }
        return statuses;
    }
    return (
        <div className='flex z-50 top-0 border-b border-black bg-gray-700 sticky'>
            <div className='flex items-center justify-between w-full px-4 py-3'>
                <div className='flex flex-col gap-0.75'>
                    <div className='flex items-start gap-2'> {/* Upper left - title + current node */}
                        <h1 className='font-semibold text-white'>Transactions</h1>
                        <div className='badge bg-orange-400 text-white'>{`Node ${NodeInfo.current_node || '?'}`}</div>
                    </div>
                </div>
                <div className='flex items-center gap-2'>
                    <h1 className='font-semibold text-white'>Status: </h1>
                    <div className='flex items-start gap-2'> { /* Lower left - node statuses */ }
                        {NodeStatusBadges()}
                    </div>
                </div>
            </div>
        </div>
    );
}

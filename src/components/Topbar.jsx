import '../App.css';

export default function Topbar({ NodeInfo = {}, SelectedNode = null, PingState = true, ShowBadges = true, onPingHealth, onChangeNode }) {
    const node = SelectedNode ?? NodeInfo?.current_node ?? null;
    const NodeStatusBadges = () => {        
        const statuses = [];
        for (const [n, c] of Object.entries(NodeInfo?.node_status || {})) { 
            const badgeColor = c.reached ? 'bg-emerald-400' : 'bg-red-400';
            const badgeActive = node != null && String(node) === String(n)
                ? 'ring-2 ring-orange-400 ring-offset-1 ring-offset-gray-700'
                : 'opacity-80 hover:opacity-100';
            statuses.push(
                <button
                    key={n}
                    type='button'
                    className={`badge-small cursor-pointer text-white ${badgeColor} ${badgeActive}`}
                    onClick={() => onChangeNode(n)}
                >
                    Node {n}
                </button>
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
                        {ShowBadges && (
                            <div className='badge bg-orange-400 text-white'>
                                {`Node ${node ?? '?'}`}
                            </div>
                        )}
                    </div>
                </div>
                { ShowBadges && (
                    <div className='flex items-center gap-2'>
                        <h1 className='font-semibold text-white'>Status: </h1>
                        <div className='flex items-start gap-2'> { /* Lower left - node statuses */ }
                            {NodeStatusBadges()}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}

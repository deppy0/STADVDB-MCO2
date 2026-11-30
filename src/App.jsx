import { createRoot } from 'react-dom/client';
import { useCallback, useEffect, useState } from 'react';
import { fetchHealth, fetchRecords } from './lib/ddb';
//import RecordsTable from './components/RecordsTable';
import Records from './components/Records';
import Topbar from './components/Topbar';

export const DEFAULT_SORT_COLUMN = 'trans_id';

export default function App() {
    const [nodeInfo, setNodeInfo] = useState({});
    const [syncCount, setSyncCount] = useState(0); // TODO: syncing still under construction
    const [isPinging, setIsPinging] = useState(false);

    const PingHealth = useCallback(async () => {
        setIsPinging(true);
        let health = null;
        try {
            health = await fetchHealth();
        } catch (e) {
            // error
        } finally {
            setNodeInfo(health);
            setIsPinging(false);
        }
    }, []);

    const [sortBy, setSortBy] = useState({ column: DEFAULT_SORT_COLUMN, direction: 'ASC' });
    const [rows, setRows] = useState([]);
    const [pageNumber, setPageNumber] = useState(1);
    const [sourceNode, setSourceNode] = useState(null);

    const GetRecords = useCallback(async () => {
        try {
            const orderColumn = sortBy.column ? `${sortBy.column}` : null;
            const descending = sortBy.direction === 'DESC';
            const result = await fetchRecords({
                page: pageNumber,
                node: nodeInfo.current_node,
                descending,
                orderColumn
            });
            setRows(result.data || []);
            setSourceNode(result.node);
        } catch (e) {
            setRows([]);
        }
    }, [pageNumber, sortBy]);

    const SearchQuery = async (info) => {
        setPageNumber(1);
        try {
            const orderColumn = sortBy.column ? `${sortBy.column}` : null;
            const descending = sortBy.direction === 'DESC';
            const result = await fetchRecords({
                page: pageNumber,
                node: sourceNode,
                descending,
                orderColumn,
                searchColumn: info.column,
                searchQuery: info.query,
            });
            setRows(result.data || []);
        } catch (e) {
            setRows([]);
        }
    };
    const SortBy = async (info) => {
        setSortBy(info);
        setPageNumber(1);
    };

    useEffect(() => {
        PingHealth();
        const interval = setInterval(PingHealth, 3000);
        return () => clearInterval(interval);
    }, [PingHealth]);

    useEffect(() => {
        GetRecords();
    }, [GetRecords]);

    return (
        <>
            <Topbar
                NodeInfo={nodeInfo}
                SyncCount={syncCount}
                PingState={isPinging}
                onPingHealth={PingHealth}
            />
            <Records
                Rows={rows}
                SourceNode={sourceNode}
                SortBy={sortBy}
                PageNumber={pageNumber}
                onSortBy={SortBy}
                onRefresh={GetRecords}
                onSearchQuery={SearchQuery}
            />
        </>
    );
}

createRoot(document.getElementById('root')).render(<App />);

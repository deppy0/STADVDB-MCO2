import { createRoot } from 'react-dom/client';
import { useCallback, useEffect, useState } from 'react';
import { fetchHealth, fetchRecords } from './lib/ddb';
import Records from './components/Records';
import Topbar from './components/Topbar';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import Modal from './components/Modal';

export const DEFAULT_SORT_COLUMN = 'trans_id';

function Transactions({ UserView = false }) {
    const [nodeInfo, setNodeInfo] = useState({});
    const [isPinging, setIsPinging] = useState(false);

    const PingHealth = useCallback(async () => {
        setIsPinging(true);
        try {
            const health = await fetchHealth();
            setNodeInfo(health || {})
        } catch (e) {
            setNodeInfo({});
        } finally {
            setIsPinging(false);
        }
    }, []);

    const [tableLoading, setTableLoading] = useState(false);
    const [searchInfo, setSearchInfo] = useState({});
    const [sortBy, setSortBy] = useState({ column: DEFAULT_SORT_COLUMN, direction: 'ASC' });
    const [rows, setRows] = useState([]);
    const [pageNumber, setPageNumber] = useState(1);
    const [selectedNode, setSelectedNode] = useState(null);
    const activeNode = selectedNode ?? (
        nodeInfo?.current_node != null
            ? String(nodeInfo.current_node)
            : null
    );
    const [selectedRow, setSelectedRow] = useState(null);
    const [modalMode, setModalMode] = useState(null);
    const [message, setMessage] = useState('');
    const SelectNode = (node) => {
        setSelectedNode(String(node))
        setPageNumber(1);
    };
    const SearchQuery = (info) => {
        setSearchInfo({ ...(info || {}) });
        setPageNumber(1);
    };
    const SortBy = (info) => {
        setSortBy(info);
        setPageNumber(1);
    };
    const MovePage = (pageno) => setPageNumber(pageno);
    const GetRecords = useCallback(async () => {
        if (!UserView && activeNode == null)
            return;
        setTableLoading(true);
        setSelectedRow(null);
        try {
            const orderColumn = sortBy.column ? `${sortBy.column}` : null;
            const descending = sortBy.direction === 'DESC';
            const result = await fetchRecords({
                page: pageNumber,
                node: UserView ? null : activeNode,
                descending,
                orderColumn,
                searchColumn: searchInfo?.column ?? null,
                searchQuery: searchInfo.query ?? null,
            });
            setRows(result.data || []);
        } catch (e) {
            setRows([]);
        } finally {
            setTableLoading(false);
        }
    }, [UserView, activeNode, pageNumber, sortBy, searchInfo]);

    useEffect(() => {
        if (UserView)
            return;
        PingHealth();
        const interval = setInterval(PingHealth, 3000);
        return () => clearInterval(interval);
    }, [UserView, PingHealth]);
    const HandleTransactionSuccess = (msg) => {
        setModalMode(null);
        setSelectedRow(null);
        setMessage(msg);
        GetRecords();
    }

    useEffect(() => {
        GetRecords();
    }, [GetRecords]);
    
    return (
        <>
            <Topbar
                NodeInfo={nodeInfo}
                SelectedNode={activeNode}
                PingState={isPinging}
                ShowBadges={!UserView}
                onPingHealth={PingHealth}
                onChangeNode={SelectNode}
            />
            {message && (
                <div className='banner-success'>
                    <span>{message}</span>
                    <button type='button' onClick={() => setMessage('')}
                        className='cursor-pointer font-semibold hover:text-emerald-900'>X</button>
                </div>
            )}
            <Records
                Rows={rows}
                ShowTransactionButtons={UserView}
                SelectedRow={selectedRow}
                SortBy={sortBy}
                PageNumber={pageNumber}
                Loading={tableLoading}
                onSelectRow={setSelectedRow}
                onOpenModal={setModalMode}
                onSortBy={SortBy}
                onMovePage={MovePage}
                onRefresh={GetRecords}
                onSearchQuery={SearchQuery}
            />
            {UserView && (
                <Modal
                    Mode={modalMode}
                    RecordInfo={selectedRow}
                    onClose={() => setModalMode(null)}
                    onSuccess={HandleTransactionSuccess}
                />
            )}
        </>
    );
}

export default function App() {
    return (
        <BrowserRouter>
            <Routes>
                <Route path='/' element={<Transactions key='user' UserView={true} />} />
                <Route path='/node-view' element={<Transactions key='node-view' />} />
                <Route path='*' element={<Navigate to='/' replace />} />
            </Routes>
        </BrowserRouter>
    );
}

createRoot(document.getElementById('root')).render(<App />);

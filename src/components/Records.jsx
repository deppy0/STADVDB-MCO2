import { useState } from 'react';
import { DEFAULT_SORT_COLUMN } from '../App';
import '../App.css';

export default function Records({
    Rows, SelectedRow = null, ShowTransactionButtons = true, PageNumber, SortBy, Loading,
    onSelectRow, onOpenModal, onMovePage, onSortBy, onRefresh, onSearchQuery
}) {
    const [search, setSearch] = useState('');
    const headers = Rows.length > 0 ? Object.keys(Rows[0]) : [];
    const hasNextPage = Rows.length === 50;
    const HeaderClicked = (column) => {
        if (SortBy.column === column) {
            const direction = SortBy.direction === 'ASC' ? 'DESC' : 'ASC';
            onSortBy({ column, direction });
        } else {
            onSortBy({ column, direction: 'ASC' });
        }
    };
    const SearchQueried = (e) => {
        e.preventDefault();
        const column = SortBy.column || DEFAULT_SORT_COLUMN;
        const query = search.trim();
        if (query.length === 0)
            return onSearchQuery({});
        onSearchQuery({ column, query });
    };

    const TableHeaders = () => {
        if (headers.length === 0)
            return <th className="px-4 py-3 text-xs font-semibold text-slate-500">Records</th>
        const table_headers = [];
        for (const h of headers) {
            const isTargetSort = SortBy.column === h;
            const direction_char = SortBy.direction === 'ASC' ? '▲' : '▼';
            table_headers.push(
                <th key={h} scope='col' onClick={() => HeaderClicked(h)} className='table-header'>
                    <div className='inline-flex items-center gap-1'>
                        <span>{h}</span>
                        { isTargetSort && <span className='text-black'>{direction_char}</span> }
                    </div>
                </th>
            )
        }
        return table_headers;
    };
    const TableRows = () => {
        if (Rows.length === 0) return (
            <tr>
                <td colSpan={Math.max(headers.length + 1, 2)} className='p-4 text-center text-sm italic'>
                    No records found
                </td>
            </tr>
        );
        return Rows.map((row, rowIndex) => {
            const selected = ShowTransactionButtons && SelectedRow != null
                && String(SelectedRow.trans_id) === String(row.trans_id);
            const row_class = selected
                ? 'table-row-selected cursor-pointer'
                : ShowTransactionButtons
                    ? 'table-row cursor-pointer'
                    : 'table-row';
            return (
                <tr key={row[headers[0]] ?? rowIndex} className={row_class} onClick={() => {
                    if (!ShowTransactionButtons) return;
                    onSelectRow?.(selected ? null : row)
                }}>{
                    headers.map((col) => (
                        <td key={col} className='whitespace-nowrap px-4 py-3'>
                            {row[col]}
                        </td>
                    ))
                }</tr>
            );
        });
    };
    return (
        <div className='overflow-hidden border border-black bg-white shadow-xs p-2'>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3.5 sm:px-5">
                <form onSubmit={SearchQueried} className="flex flex-1 flex-wrap items-center gap-2 sm:max-w-md">
                    <input
                        name='query'
                        type='text'
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder={`Search ${SortBy.column}...`}
                        className='w-full min-w-[200px] flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5
                            text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/10'
                    />
                    <button type="submit" className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5
                        text-sm font-medium text-slate-700 hover:bg-slate-100">Search</button>
                </form>
                {ShowTransactionButtons && (
                    <div className='flex items-center gap-2'>
                        <button type='button' className='modal-button modal-button-3' disabled={Loading}
                            onClick={() => onOpenModal?.('a')}>Add</button>
                        <button type='button' className='modal-button modal-button-5' disabled={Loading || !SelectedRow}
                            onClick={() => onOpenModal?.('u')}>Update</button>
                        <button type='button' className='modal-button modal-button-4' disabled={Loading || !SelectedRow}
                            onClick={() => onOpenModal?.('d')}>Delete</button>
                    </div>
                )}
                <div className='flex items-start gap-2'>
                    <button type='button' disabled={Loading || PageNumber <= 1} onClick={() => onMovePage(PageNumber - 1)}
                        className='rounded-lg border border-black bg-blue px-3 py-2 font-medium text-black disabled:opacity-40'
                    >Previous</button>
                    <button type='button' disabled={Loading || !hasNextPage} onClick={() => onMovePage(PageNumber + 1)}
                        className='rounded-lg border border-black bg-blue px-3 py-2 font-medium text-black disabled:opacity-40'
                    >Next</button>
                </div>
            </div>
            <div className='overflow-x-auto'>
                <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                    <thead>
                        <tr>
                            {TableHeaders()}
                        </tr>
                    </thead>
                    <tbody className='divide-y divide-slate-100 bg-white'>
                        {TableRows()}
                    </tbody>
                </table>
            </div>
        </div>
    );
}
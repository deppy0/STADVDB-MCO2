export const default_table = 'trans_fact';
export const per_page = 50;

export async function fetchHealth() {
    const response = await fetch('/api/health');
    const json = await response.json();
    if (!response.ok)
        throw new Error(json.error || 'Unable to check for node health');
    return json;
}

export async function fetchRecords({
    table = default_table,
    page = 1,
    node = null,
    orderColumn = null,
    descending = false,
    searchColumn = null,
    searchQuery = null,
    selectColumns = [],
} = {}) {
    const params = new URLSearchParams();
    params.set('table', table);
    params.set('page', String(page));
    if (node != null && node !== '')
        params.set('node', String(node));
    if (orderColumn != null)
        params.set('order_column', orderColumn);
    if (descending)
        params.set('descending', 'true');
    if (searchColumn !== null && searchQuery !== null && searchQuery !== '') {
        params.set('search_column', searchColumn);
        params.set('search_query', searchQuery);
    }
    if (Array.isArray(selectColumns) && selectColumns.length > 0)
        selectColumns.forEach((c) => params.append('select_column', c));
    const response = await fetch(`/api/records?${params.toString()}`);
    const json = await response.json();
    if (!response.ok)
        throw new Error(json.error || 'Unable to obtain records');
    return json;
}

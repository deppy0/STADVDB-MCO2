export const default_table = 'trans_fact';
export const per_page = 50;
const url_prefix = import.meta.env.VITE_SERVER_URL || '';

async function request(url, options = {}, fallbackMsg = 'Error on request') {
    const response = await fetch(url, options);
    const json = await response.json().catch(() => ({}));
    if (!response.ok)
        throw new Error(json.error || fallbackMsg);
    return json;
}

export async function fetchHealth() {
    return request(`${url_prefix}/api/health`, {}, 'Unable to check for node health');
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
    if (searchColumn != null && searchQuery != null && searchQuery !== '') {
        params.set('search_column', searchColumn);
        params.set('search_query', searchQuery);
    }
    if (Array.isArray(selectColumns) && selectColumns.length > 0)
        selectColumns.forEach((c) => params.append('select_column', c));
    return request(`${url_prefix}/api/records?${params.toString()}`, {}, 'Unable to obtain records');
}

export async function add({ account_id, trans_date, amount, balance }) {
    return request(
        `${url_prefix}/api/records`,
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                account_id: Number(account_id),
                trans_date: String(trans_date),
                amount: Number(amount),
                balance: Number(balance)
            }),
        },
        'Unable to add requested record'
    );
}

export async function update(trans_id, { target_column, set_value }) {
    const id = encodeURIComponent(String(trans_id));
    return request(
        `${url_prefix}/api/records/${id}`,
        {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                target_column,
                set_value: Number(set_value),
            }),
        },
        'Unable to update requested record'
    );
}

export async function remove(trans_id) {
    const id = encodeURIComponent(String(trans_id));
    return request(`${url_prefix}/api/records/${id}`, { method: 'DELETE' }, 'Unable to delete requested record');
}

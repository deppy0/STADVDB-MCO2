import { useEffect, useState } from "react";
import { add, update, remove } from "../lib/ddb";

function formatDate(d) {
    return d ? String(d).slice(0, 10) : '';
}

export default function Modal({ Mode, RecordInfo, onClose, onSuccess }) {
    const [accountId, setAccountId] = useState('');
    const [transDate, setTransDate] = useState('');
    const [amount, setAmount] = useState('');
    const [balance, setBalance] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [error, setError] = useState('');    
    useEffect(() => {
        setError('');
        setIsSubmitting(false);
        if (Mode === 'a') {
            setAccountId('');
            setTransDate('');
            setAmount('');
            setBalance('');
        } else if (Mode === 'u' && RecordInfo) {
            setAccountId(String(RecordInfo.account_id ?? ''));
            setTransDate(formatDate(RecordInfo.trans_date));
            setAmount(String(RecordInfo.amount ?? ''));
            setBalance(String(RecordInfo.balance ?? ''));
        }
    }, [Mode, RecordInfo]);
    useEffect(() => {
        if (!Mode)
            return;
        const onKeyDown = (e) => {
            if (e.key === 'Escape' && !isSubmitting)
                onClose();   
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [isSubmitting, Mode, onClose]);
    const ValidateNumerics = () => {
        const field_account_id = Number(accountId);
        const field_amount = Number(amount);
        const field_balance = Number(balance);
        if (accountId.trim() === '' || !Number.isInteger(field_account_id) || field_account_id <= 0)
            return { error: '"account_id" must be a positive integer' };
        if (amount.trim() === '' || !Number.isFinite(field_amount))
            return { error: '"amount" must be a valid number' };
        if (balance.trim() === '' || !Number.isFinite(field_balance))
            return { error: '"balance" must be a valid number' };
        return { field_account_id, field_amount, field_balance };
    };
    const HandleSubmit = async (e) => {
        e.preventDefault();
        if (isSubmitting)
            return;
        setError('');
        const re_date = /^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/;
        switch (Mode) {
            case 'a': {
                const {
                    error,
                    field_account_id,
                    field_amount,
                    field_balance
                } = ValidateNumerics();
                const today = new Date().toLocaleDateString('en-CA');
                if (error)
                    return setError(error);
                if (!re_date.test(transDate) || today < transDate)
                    return setError(`"trans_date" should be before today and is in YYYY-MM-DD format`);
                setIsSubmitting(true);
                try {
                    await add({
                        account_id: field_account_id,
                        trans_date: transDate,
                        amount: field_amount,
                        balance: field_balance,
                    });
                    onSuccess('Record added successfully');
                } catch (ex) {
                    setError(ex.message)
                } finally {
                    setIsSubmitting(false);
                }
                break;
            }
            case 'u': {
                const {
                    error,
                    field_account_id,
                    field_amount,
                    field_balance
                } = ValidateNumerics();
                if (error)
                    return setError(error);
                const changes = [];
                if (field_account_id !== Number(RecordInfo.account_id))
                    changes.push({ target_column: 'account_id', set_value: field_account_id });
                if (field_amount !== Number(RecordInfo.amount))
                    changes.push({ target_column: 'amount', set_value: field_amount });
                if (field_balance !== Number(RecordInfo.balance))
                    changes.push({ target_column: 'balance', set_value: field_balance });
                if (changes.length === 0)
                    return setError('No changes submitted');
                setIsSubmitting(true);
                try {
                    for (const c of changes)
                        await update(RecordInfo.trans_id, c);
                    onSuccess('Record updated successfully');
                } catch (ex) {
                    setError(ex.message)
                } finally {
                    setIsSubmitting(false);
                }
                break;
            }
            case 'd': {
                setIsSubmitting(true);
                try {
                    await remove(RecordInfo.trans_id);
                    onSuccess('Record deleted successfully');
                } catch (ex) {
                    setError(ex.message);
                } finally {
                    setIsSubmitting(false);
                }
                break;
            }
        }
    }
    if (!Mode)
        return null;
    if ((Mode === 'u' || Mode === 'd') && !RecordInfo)
        return null;
    return (
        <div className='modal-backdrop' onClick={() => { if (!isSubmitting) onClose(); }}>
            <div className='modal-card' onClick={(e) => e.stopPropagation()}>
                <div className='modal-header'>
                    <h2 className='font-semibold'>{
                        Mode === 'a' ? 'Add' :
                        Mode === 'u' ? 'Update' :
                        Mode === 'd' ? 'Delete' : 'Modal'
                    }</h2>
                    <button
                        type='button'
                        disabled={isSubmitting}
                        onClick={onClose}
                        className='select-none cursor-pointer disabled:opacity-40'
                    >X</button>
                </div>
                <form onSubmit={HandleSubmit}>
                    <div className='space-y-3 px-5 py-4'>
                        { error && (
                            <div className='alert-error'>{error}</div>
                        )}
                        {Mode === 'd' ? (
                            <div className='space-y-2 text-sm text-slate-700'>
                                <p>Are you sure you want to delete this record?</p>
                                <div><span className='font-semibold'>trans_id:</span> {RecordInfo.trans_id}</div>
                                <div><span className='font-semibold'>account_id:</span> {RecordInfo.account_id}</div>
                                <div><span className='font-semibold'>trans_date:</span> {formatDate(RecordInfo.trans_date)}</div>
                                <div><span className='font-semibold'>amount:</span> {RecordInfo.amount}</div>
                                <div><span className='font-semibold'>balance:</span> {RecordInfo.balance}</div>
                            </div>
                        ) : (<>
                            {Mode === 'u' && (
                                <div>
                                    <label className='form-label'>trans_id</label>
                                    <input type='text' value={String(RecordInfo.trans_id)} className='input-readonly' readOnly />
                                </div>
                            )}
                            <div>
                                <label className='form-label'>account_id</label>
                                <input type='number' step='1' min='1' value={accountId} placeholder='e.g. 1'
                                    onChange={(e) => setAccountId(e.target.value)} className='input-field' required />
                            </div>
                            <div>
                                <label className='form-label'>trans_date</label>
                                <input
                                    type='date'
                                    value={transDate}
                                    onChange={(e) => setTransDate(e.target.value)}
                                    onKeyDown={(e) => { if (e.key !== 'Tab') e.preventDefault() }}
                                    className={Mode === 'u' ? 'input-readonly' : 'input-field'}
                                    required={Mode === 'a' || Mode == 'u'}
                                    readOnly={Mode === 'u'}
                                    disabled={Mode === 'u'}
                                />
                            </div>
                            <div className='grid grid-cols-2 gap-3'>
                                <div>
                                    <label className='form-label'>amount</label>
                                    <input type='number' step='any' value={amount} onChange={(e) => setAmount(e.target.value)}
                                        placeholder='e.g. 1.0' className='input-field' required />
                                </div>
                                <div>
                                    <label className='form-label'>balance</label>
                                    <input type='number' step='any' value={balance} onChange={(e) => setBalance(e.target.value)}
                                        placeholder='e.g. 1.0' className='input-field' required />
                                </div>
                            </div>
                        </>)}
                    </div>
                    <div className='modal-footer'>
                        <button type='button' className='modal-button modal-button-2' disabled={isSubmitting} onClick={onClose}>Cancel</button>
                        <button type='submit' className={`modal-button ${Mode === 'd' ? 'modal-button-4' : 'modal-button-3'}`} disabled={isSubmitting}>
                            { isSubmitting ? '...' : Mode === 'd' ? 'Delete' : 'Submit' }
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}

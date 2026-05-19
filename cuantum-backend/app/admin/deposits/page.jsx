'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiGet, apiPost } from '../../../app/lib/api';

export default function AdminDepositsPage() {
  const router = useRouter();
  const [me, setMe] = useState(null);
  const [rows, setRows] = useState([]);
  const [status, setStatus] = useState('pending'); // filter
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [actBusy, setActBusy] = useState('');

  async function loadMeAndData(selectedStatus = status) {
    setErr('');
    setLoading(true);
    try {
      // 1) who am i?
      const m = await apiGet('/api/auth/me'); // must be a client-call (sends Bearer)
      setMe(m);

      if (!m?.role || m.role !== 'admin') {
        setErr('Admin only');
        // optionally redirect non-admins:
        // router.replace('/');
        setRows([]);
        return;
      }

      // 2) fetch deposits with filter (admin-only endpoint)
      const q = selectedStatus ? `?status=${encodeURIComponent(selectedStatus)}` : '';
      const list = await apiGet(`/api/deposits${q}`);
      setRows(Array.isArray(list) ? list : []);
    } catch (e) {
      setErr(e.message || 'Failed to load');
      setRows([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadMeAndData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // refetch when the status filter changes
    loadMeAndData(status);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  async function approve(id) {
    setActBusy(id + ':approve');
    setErr('');
    try {
      await apiPost(`/api/deposits/${id}/approve`, {});
      await loadMeAndData();
    } catch (e) {
      setErr(e.message || 'Approve failed');
    } finally {
      setActBusy('');
    }
  }

  async function reject(id) {
    const reason = window.prompt('Reason (optional):') || '';
    setActBusy(id + ':reject');
    setErr('');
    try {
      await apiPost(`/api/deposits/${id}/reject`, { reason });
      await loadMeAndData();
    } catch (e) {
      setErr(e.message || 'Reject failed');
    } finally {
      setActBusy('');
    }
  }

  const pendingCount = useMemo(() => rows.filter(r => r.status === 'pending').length, [rows]);

  return (
    <div className="max-w-6xl mx-auto p-4 md:p-6 text-white">
      <h1 className="text-xl md:text-2xl font-bold mb-6">Admin · Deposits</h1>

      <div className="flex flex-col md:flex-row gap-4 md:items-center mb-6">
        <div className="text-sm text-gray-400">
          {me ? `Logged in as ${me.email} (${me.role})` : 'Checking session…'}
        </div>
        <div className="md:ml-auto flex gap-2">
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="px-3 py-1.5 bg-gray-900 text-white border border-gray-800 rounded text-sm"
          >
            <option value="">All</option>
            <option value="pending">Pending</option>
            <option value="approved">Approved</option>
            <option value="rejected">Rejected</option>
          </select>
          <button
            onClick={() => loadMeAndData()}
            disabled={loading}
            className="px-3 py-1.5 bg-gray-800 hover:bg-gray-700 text-white border border-gray-700 rounded text-sm"
          >
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      {err && <div className="text-red-400 mb-4">{err}</div>}

      <div className="text-xs text-gray-400 mb-4">
        Showing {rows.length} rows {status === 'pending' ? `(pending: ${pendingCount})` : ''}
      </div>

      <div className="overflow-x-auto rounded border border-gray-800">
        <table className="w-full text-left text-sm text-gray-300">
          <thead className="bg-gray-900 text-gray-400">
            <tr>
              <th className="p-3">Created</th>
              <th className="p-3">User</th>
              <th className="p-3">Method</th>
              <th className="p-3">Amount</th>
              <th className="p-3">Status</th>
              <th className="p-3">Meta</th>
              <th className="p-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {!loading && rows.map(d => (
              <tr key={d._id} className="border-b border-gray-800 hover:bg-gray-800/50">
                <td className="p-3 whitespace-nowrap">{new Date(d.createdAt).toLocaleString()}</td>
                <td className="p-3">{d.user?.email || d.user || '-'}</td>
                <td className="p-3">{d.method}</td>
                <td className="p-3 text-emerald-400 font-medium">{Number(d.amount || 0).toFixed(2)} {d.currency || 'USD'}</td>
                <td className="p-3">{d.status}</td>
                <td className="p-3 text-xs text-gray-500 max-w-xs truncate">
                  {d?.meta ? JSON.stringify(d.meta) : '-'}
                </td>
                <td className="p-3 whitespace-nowrap">
                  {d.status === 'pending' ? (
                    <div className="flex gap-2">
                      <button
                        disabled={actBusy === d._id + ':approve'}
                        onClick={() => approve(d._id)}
                        className="px-2 py-1 bg-emerald-800 hover:bg-emerald-700 text-white rounded text-xs"
                      >
                        {actBusy === d._id + ':approve' ? 'Approving…' : 'Approve'}
                      </button>
                      <button
                        disabled={actBusy === d._id + ':reject'}
                        onClick={() => reject(d._id)}
                        className="px-2 py-1 bg-red-900 hover:bg-red-800 text-white rounded text-xs"
                      >
                        {actBusy === d._id + ':reject' ? 'Rejecting…' : 'Reject'}
                      </button>
                    </div>
                  ) : (
                    <span className="text-gray-500">—</span>
                  )}
                </td>
              </tr>
            ))}
            {!loading && rows.length === 0 && (
              <tr><td colSpan={7} className="p-4 text-center text-gray-500">No deposits.</td></tr>
            )}
            {loading && (
              <tr><td colSpan={7} className="p-4 text-center text-gray-500">Loading…</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

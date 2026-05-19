"use client";
import { apiGet, apiPost, apiPut, apiDelete } from "../lib/api";
import { useEffect, useState } from "react";

export default function Exchanges() {
  const [rows, setRows] = useState([]);
  const [editingId, setEditingId] = useState(null);
  const [formData, setFormData] = useState({
    label: "",
    apiKey: "",
    venue: "binanceusdm",
    apiSecret: "",
    accountType: "futures",
    apiPass: "",
  });

  useEffect(() => {
    apiGet("/api/exchanges")
      .then(setRows)
      .catch((e) => alert(e));
  }, []);

  function handleChange(e) {
    setFormData({ ...formData, [e.target.name]: e.target.value });
  }

  async function onSubmit(e) {
    e.preventDefault();
    try {
      if (editingId) {
        await apiPut(`/api/exchanges/${editingId}`, formData);
        alert("Updated exchange");
      } else {
        const r = await apiPost("/api/exchanges", formData);
        alert("Created exchange " + r._id);
      }
      location.reload();
    } catch (err) {
      alert(err);
    }
  }

  function onEdit(x) {
    setEditingId(x._id);
    setFormData({
      label: x.label || "",
      apiKey: x.apiKey || "",
      venue: x.venue || "binanceusdm",
      apiSecret: x.apiSecret || "",
      accountType: x.accountType || "futures",
      apiPass: x.apiPass || "",
    });
    // Scroll to top to see the form
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function onCancel() {
    setEditingId(null);
    setFormData({
      label: "",
      apiKey: "",
      venue: "binanceusdm",
      apiSecret: "",
      accountType: "futures",
      apiPass: "",
    });
  }

  // Helper for "Path" column (venue/type)
  const getPath = (venue, type) => `${venue}/${type || "spot"}`;

  // Referral links from ENV
  const referralLinks = {
    binanceusdm: process.env.NEXT_PUBLIC_BINANCE_REFLINK || process.env.BINANCE_REFLINK,
    bybit: process.env.NEXT_PUBLIC_BYBIT_REFLINK || process.env.BYBIT_REFLINK,
    bitget: process.env.NEXT_PUBLIC_BITGET_REFLINK || process.env.BITGET_REFLINK,
    okx: process.env.NEXT_PUBLIC_OKX_REFLINK || process.env.OKX_REFLINK,
    mexc: "",
    bitunix: "",
  };

  const currentRefLink = referralLinks[formData.venue];

  function MobileExchangeCard({ x }) {
    const shortKey = x.apiKey && x.apiKey.length > 20 
      ? `${x.apiKey.substring(0, 10)}••••••••${x.apiKey.substring(x.apiKey.length - 6)}`
      : x.apiKey;

    return (
      <div className="bg-[#15211A] rounded-xl border border-[#2b3a33] p-5 space-y-4 shadow-md">
        <div className="flex justify-between items-start gap-4">
          <div className="min-w-0">
            <h3 className="text-white font-bold text-lg truncate">{x.label || x.venue}</h3>
            <div className="text-xs text-gray-400 mt-1">
              {getPath(x.venue, x.accountType)}
            </div>
          </div>
          <div className="flex gap-2 shrink-0">
            <button
              className="px-3 py-2 rounded-lg bg-[#1e2f2a] border border-[#3d5248] text-blue-300 hover:bg-[#253832] transition-colors"
              onClick={() => onEdit(x)}
            >
              <span className="text-xs font-semibold">Edit</span>
            </button>
            <button
              className="px-3 py-2 rounded-lg bg-[#2f1e1e] border border-[#523d3d] text-red-300 hover:bg-[#3d2525] transition-colors"
              onClick={() => {
                if (confirm("Are you sure you want to delete this exchange?")) {
                  apiDelete(`/api/exchanges?id=${x._id}`)
                    .then(() => location.reload())
                    .catch(alert);
                }
              }}
            >
              <span className="text-xs font-semibold">Del</span>
            </button>
          </div>
        </div>
        <div className="bg-[#0f1f1a] p-3 rounded-lg border border-[#2b3a33]">
          <div className="text-[10px] text-gray-500 uppercase mb-1 font-bold tracking-wider">API Key</div>
          <div className="text-sm text-blue-400 font-mono break-all">
            {shortKey}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-exchange min-h-content">
      <div className="container mx-auto px-4 py-10">
        <div className="text-center font-semibold text-5xl text-white mb-8">
          Exchanges
        </div>
        <div className="grid lg:grid-cols-1 gap-6">
          {/* Add/Edit Exchange Form */}
          <div className="bg-[#15211A] rounded-3xl w-full p-6 lg:p-10 border border-[#2b3a33]">
            <div className="font-semibold text-2xl mb-6 text-white">
              {editingId ? "Edit Exchange" : "Add Exchange"}
            </div>
            <form onSubmit={onSubmit}>
              <div className="flex flex-col gap-6">
                <div className="grid lg:grid-cols-2 gap-6">
                  <div className="flex flex-col gap-2">
                    <label className="text-gray-300 ml-1">Label</label>
                    <input
                      name="label"
                      value={formData.label}
                      onChange={handleChange}
                      placeholder="Binance Futures Main"
                      className="p-3 rounded-xl !bg-[#0f1f1a] !text-white !border !border-[#2b3a33] focus:!border-green-400 focus:outline-none"
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <label className="text-gray-300 ml-1">API Key</label>
                    <input
                      name="apiKey"
                      value={formData.apiKey}
                      onChange={handleChange}
                      required
                      className="p-3 rounded-xl !bg-[#0f1f1a] !text-white !border !border-[#2b3a33] focus:!border-green-400 focus:outline-none"
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <label className="text-gray-300 ml-1">Venue</label>
                    <select
                      name="venue"
                      value={formData.venue}
                      onChange={handleChange}
                      required
                      className="p-3 rounded-xl !bg-[#0f1f1a] !text-white !border !border-[#2b3a33] focus:!border-green-400 focus:outline-none"
                    >
                      <option value="binanceusdm">Binanceusdm</option>
                      <option value="okx">OKX</option>
                      <option value="bybit">Bybit</option>
                      <option value="bitget">Bitget</option>
                      <option value="mexc">MEXC</option>
                      <option value="bitunix">Bitunix</option>
                    </select>
                  </div>
                  <div className="flex flex-col gap-2">
                    <label className="text-gray-300 ml-1">API Secret</label>
                    <input
                      name="apiSecret"
                      value={formData.apiSecret}
                      onChange={handleChange}
                      required
                      className="p-3 rounded-xl !bg-[#0f1f1a] !text-white !border !border-[#2b3a33] focus:!border-green-400 focus:outline-none"
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <label className="text-gray-300 ml-1">Account Type</label>
                    <select
                      name="accountType"
                      value={formData.accountType}
                      onChange={handleChange}
                      className="p-3 rounded-xl !bg-[#0f1f1a] !text-white !border !border-[#2b3a33] focus:!border-green-400 focus:outline-none"
                    >
                      <option value="futures">futures</option>
                      <option value="spot">spot</option>
                    </select>
                  </div>
                  <div className="flex flex-col gap-2">
                    <label className="text-gray-300 ml-1">API Pass (OKX/Bitget)</label>
                    <input
                      name="apiPass"
                      value={formData.apiPass}
                      onChange={handleChange}
                      className="p-3 rounded-xl !bg-[#0f1f1a] !text-white !border !border-[#2b3a33] focus:!border-green-400 focus:outline-none"
                    />
                  </div>
                </div>
                <div className="lg:w-1/2 mx-auto mt-4 flex gap-4">
                  {editingId && (
                    <button
                      type="button"
                      onClick={onCancel}
                      className="w-full py-3 rounded-xl border border-[#2b3a33] text-gray-300 hover:bg-[#1f2f28] transition font-semibold"
                    >
                      Cancel
                    </button>
                  )}
                  <button
                    className="btn-primary cursor-pointer w-full shadow-lg shadow-green-900/20 py-3 rounded-xl font-semibold bg-green-500 text-black hover:bg-green-400 transition"
                    type="submit"
                  >
                    {editingId ? "Update Exchange" : "Connect Exchange"}
                  </button>
                </div>
                
                {currentRefLink && (
                  <div className="text-center text-sm text-gray-400">
                    Don't have an account?{" "}
                    <a
                      href={currentRefLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-green-400 hover:text-green-300 underline"
                    >
                      create a new account
                    </a>
                  </div>
                )}
              </div>
            </form>
          </div>

          {/* Connected Exchange List */}
          <div className="block text-center mt-8">
            <div className="font-semibold text-2xl mb-6 text-white">
              Connected Exchange List
            </div>

            {/* Mobile List View */}
            <div className="md:hidden flex flex-col gap-4">
              {rows.length === 0 && (
                <div className="text-gray-400 py-8 border border-dashed border-[#2b3a33] rounded-xl">
                  No exchanges connected yet.
                </div>
              )}
              {rows.map((x) => (
                <MobileExchangeCard key={x._id} x={x} />
              ))}
            </div>

            {/* Desktop Table View */}
            <div className="hidden md:block w-full overflow-x-auto rounded-3xl border border-[#2b3a33] bg-[#15211A]">
              <table className="min-w-full text-sm table-fixed w-full">
                <thead className="bg-gradient-green text-white">
                  <tr>
                    <th className="px-6 py-4 text-left font-semibold w-[20%]">
                      Label
                    </th>
                    <th className="px-6 py-4 text-left font-semibold w-[20%]">
                      Path
                    </th>
                    <th className="px-6 py-4 text-left font-semibold w-[40%]">
                      Key
                    </th>
                    <th className="px-6 py-4 text-center font-semibold w-[20%]">
                      Action
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#2b3a33]">
                  {rows.length === 0 ? (
                    <tr>
                      <td colSpan="4" className="py-8 text-gray-400">
                        No exchanges connected yet.
                      </td>
                    </tr>
                  ) : (
                    rows.map((x) => (
                      <tr
                        key={x._id}
                        className="hover:bg-[#1a2922] transition-colors"
                      >
                        <td className="px-6 py-4 text-left text-white font-medium">
                          {x.label || x.venue}
                        </td>
                        <td className="px-6 py-4 text-left text-gray-300">
                          {getPath(x.venue, x.accountType)}
                        </td>
                        <td className="px-6 py-4 text-left text-blue-400 truncate max-w-[200px]">
                          {x.apiKey}
                        </td>
                        <td className="px-6 py-4">
                          <div className="flex justify-center gap-3">
                            <button
                              className="px-4 py-1.5 rounded-full bg-[#1e2f2a] border border-[#3d5248] text-blue-300 text-xs hover:bg-[#253832] transition"
                              onClick={() => onEdit(x)}
                            >
                              Edit
                            </button>
                            <button
                              className="px-4 py-1.5 rounded-full bg-[#2f1e1e] border border-[#523d3d] text-red-300 text-xs hover:bg-[#3d2525] transition"
                              onClick={() => {
                                if (
                                  confirm(
                                    "Are you sure you want to delete this exchange?"
                                  )
                                ) {
                                  apiDelete(`/api/exchanges?id=${x._id}`)
                                    .then(() => location.reload())
                                    .catch(alert);
                                }
                              }}
                            >
                              Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

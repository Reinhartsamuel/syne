import { useState } from "react";
import { X, AlertTriangle, Target, StopCircle, Zap } from "lucide-react";
import { apiPost } from "../../lib/api";

export default function PositionActionModal({ position, onSuccess }) {
  const [isOpen, setIsOpen] = useState(false);
  const [mode, setMode] = useState("menu"); // menu, close, tp, sl
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [price, setPrice] = useState("");

  if (!position) return null;

  // Extract accountId from position._id (format: "accountId-Symbol")
  // But wait, symbol can contain hyphens (e.g. BTC-USDT).
  // The backend constructs _id as `${acc._id}-${p.symbol}`.
  // Account ID is usually a Mongo ID (hex string).
  // Safest way: split by first hyphen? Mongo IDs don't have hyphens.
  // But wait, the symbol comes from CCXT, could be anything.
  // Let's rely on the fact that Mongo ObjectId is 24 hex chars.
  const accountId = position._id.substring(0, 24); 
  // Verify length just in case
  const isValidId = /^[0-9a-fA-F]{24}$/.test(accountId);
  
  const reset = () => {
    setMode("menu");
    setPrice("");
    setError(null);
    setLoading(false);
  };

  const handleClose = () => {
    setIsOpen(false);
    reset();
  };

  const executeAction = async () => {
    setLoading(true);
    setError(null);

    try {
      if (mode === "close") {
        await apiPost("/api/orders/close", {
          accountId,
          symbol: position.symbol,
          side: position.side,
          size: position.size,
        });
        alert("Position closed successfully!");
      } else if (mode === "tp") {
        await apiPost("/api/orders/tpsl", {
          accountId,
          symbol: position.symbol,
          side: position.side,
          size: position.size,
          type: "TP",
          triggerPrice: parseFloat(price),
        });
        alert("Take Profit set successfully!");
      } else if (mode === "sl") {
        await apiPost("/api/orders/tpsl", {
          accountId,
          symbol: position.symbol,
          side: position.side,
          size: position.size,
          type: "SL",
          triggerPrice: parseFloat(price),
        });
        alert("Stop Loss set successfully!");
      }

      handleClose();
      if (onSuccess) onSuccess();
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  if (!isOpen) {
    return (
      <button
        onClick={() => setIsOpen(true)}
        className="p-2 bg-white/5 hover:bg-white/10 rounded-full transition-colors text-yellow-400"
        title="Manage Position"
      >
        <Zap className="w-4 h-4" />
      </button>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
      <div className="bg-[#15211A] border border-white/10 rounded-2xl w-full max-w-sm overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="p-4 border-b border-white/5 flex justify-between items-center bg-white/5">
          <h3 className="font-bold text-white flex items-center gap-2">
            <Zap className="w-4 h-4 text-yellow-400" />
            Manage {position.symbol}
          </h3>
          <button onClick={handleClose} className="text-gray-400 hover:text-white">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6">
          {error && (
            <div className="mb-4 p-3 bg-red-500/20 border border-red-500/30 rounded-xl text-red-200 text-sm flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 flex-shrink-0" />
              {error}
            </div>
          )}

          {mode === "menu" && (
            <div className="grid gap-3">
              <button
                onClick={() => setMode("close")}
                className="flex items-center gap-3 w-full p-4 bg-red-500/10 hover:bg-red-500/20 border border-red-500/20 rounded-xl transition-all group"
              >
                <div className="bg-red-500/20 p-2 rounded-lg group-hover:bg-red-500/30 transition-colors">
                  <X className="w-5 h-5 text-red-500" />
                </div>
                <div className="text-left">
                  <div className="font-bold text-red-400">Close Position</div>
                  <div className="text-xs text-red-400/60">Market close immediately</div>
                </div>
              </button>

              <button
                onClick={() => setMode("tp")}
                className="flex items-center gap-3 w-full p-4 bg-green-500/10 hover:bg-green-500/20 border border-green-500/20 rounded-xl transition-all group"
              >
                <div className="bg-green-500/20 p-2 rounded-lg group-hover:bg-green-500/30 transition-colors">
                  <Target className="w-5 h-5 text-green-500" />
                </div>
                <div className="text-left">
                  <div className="font-bold text-green-400">Take Profit</div>
                  <div className="text-xs text-green-400/60">Set TP target price</div>
                </div>
              </button>

              <button
                onClick={() => setMode("sl")}
                className="flex items-center gap-3 w-full p-4 bg-orange-500/10 hover:bg-orange-500/20 border border-orange-500/20 rounded-xl transition-all group"
              >
                <div className="bg-orange-500/20 p-2 rounded-lg group-hover:bg-orange-500/30 transition-colors">
                  <StopCircle className="w-5 h-5 text-orange-500" />
                </div>
                <div className="text-left">
                  <div className="font-bold text-orange-400">Stop Loss</div>
                  <div className="text-xs text-orange-400/60">Set SL protection price</div>
                </div>
              </button>
            </div>
          )}

          {mode === "close" && (
            <div className="text-center space-y-4">
              <div className="w-16 h-16 bg-red-500/10 rounded-full flex items-center justify-center mx-auto mb-2">
                <AlertTriangle className="w-8 h-8 text-red-500" />
              </div>
              <p className="text-gray-300">
                Are you sure you want to close this position at <strong>Market Price</strong>?
              </p>
              <div className="p-3 bg-black/20 rounded-lg text-sm font-mono text-gray-400">
                Size: {position.size} {position.symbol}
              </div>
              
              <div className="grid grid-cols-2 gap-3 pt-2">
                <button
                  onClick={reset}
                  className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white font-medium"
                >
                  Cancel
                </button>
                <button
                  onClick={executeAction}
                  disabled={loading}
                  className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white font-bold disabled:opacity-50"
                >
                  {loading ? "Closing..." : "Confirm Close"}
                </button>
              </div>
            </div>
          )}

          {(mode === "tp" || mode === "sl") && (
            <div className="space-y-4">
              <div>
                <label className="block text-xs text-gray-500 uppercase font-bold mb-2">
                  {mode === "tp" ? "Take Profit" : "Stop Loss"} Price
                </label>
                <div className="relative">
                  <input
                    type="number"
                    value={price}
                    onChange={(e) => setPrice(e.target.value)}
                    placeholder="0.00"
                    className="w-full bg-black/20 border border-white/10 rounded-xl px-4 py-3 text-white font-mono focus:outline-none focus:border-yellow-500/50"
                  />
                  <span className="absolute right-4 top-3 text-gray-500 text-sm">USDT</span>
                </div>
                <div className="flex justify-between text-xs text-gray-500 mt-2 px-1">
                  <span>Entry: {position.entryPrice}</span>
                  <span>Mark: {position.markPrice || position.price}</span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 pt-2">
                <button
                  onClick={reset}
                  className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white font-medium"
                >
                  Cancel
                </button>
                <button
                  onClick={executeAction}
                  disabled={loading || !price}
                  className={`px-4 py-2 rounded-lg font-bold disabled:opacity-50 ${
                    mode === "tp" 
                      ? "bg-green-600 hover:bg-green-500 text-white" 
                      : "bg-orange-600 hover:bg-orange-500 text-white"
                  }`}
                >
                  {loading ? "Setting..." : `Set ${mode.toUpperCase()}`}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

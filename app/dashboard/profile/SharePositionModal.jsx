"use client";

import { useRef, useState, useEffect } from "react";
import html2canvas from "html2canvas";
import { QRCodeSVG } from "qrcode.react";
import { X, Share2, Download } from "lucide-react";

function formatNumber(num, decimals = 2) {
  if (!num && num !== 0) return "-";
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  }).format(num);
}

// Helper to get icon path based on symbol
function getCoinIcon(symbol) {
  const s = symbol?.toUpperCase() || "";
  if (s.includes("BTC")) return "/images/icon-bitcoin.png";
  if (s.includes("ETH")) return "/images/icon-eth.png";
  if (s.includes("BNB")) return "/images/icon-bnb.png";
  if (s.includes("SOL")) return "/images/icon-solana.png";
  // Fallback to logo icon if no specific coin icon found
  return "/images/logo-icon.png";
}

export default function SharePositionModal({ position, referralCode, userName }) {
  const [isOpen, setIsOpen] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [dateStr, setDateStr] = useState("");
  const cardRef = useRef(null);

  const isBuy = position.side?.toLowerCase() === "buy" || position.side?.toLowerCase() === "long";
  const pnl = position.pnl || 0;
  const leverage = position.leverage || 1;
  const entryPrice = position.entryPrice || position.price || 0;
  const markPrice = position.markPrice || 0; // Or current price if mark not available
  
  // Calculate PnL Percentage (ROI)
  let pnlPercent = position.percentage || position.pnlPercent || position.roi;
  if (pnlPercent === undefined || pnlPercent === null) {
      if (entryPrice > 0 && markPrice > 0) {
          const rawPercent = ((markPrice - entryPrice) / entryPrice) * 100;
          const directionMultiplier = isBuy ? 1 : -1;
          pnlPercent = rawPercent * directionMultiplier * leverage;
      } else {
          pnlPercent = 0;
      }
  }

  const symbol = position.symbol || "Unknown";
  
  // Clean symbol: "BTC/USDT:USDT" -> "BTC/USDT"
  const displaySymbol = symbol.split(':')[0];
  const coinIcon = getCoinIcon(displaySymbol);

  // Set date on mount to access window/locale
  useEffect(() => {
    if (isOpen) {
        const now = new Date();
        // Format: YYYY-MM-DD HH:mm:ss (Local Time)
        // e.g. 2026-01-31 23:50:32
        const year = now.getFullYear();
        const month = String(now.getMonth() + 1).padStart(2, '0');
        const day = String(now.getDate()).padStart(2, '0');
        const hours = String(now.getHours()).padStart(2, '0');
        const minutes = String(now.getMinutes()).padStart(2, '0');
        const seconds = String(now.getSeconds()).padStart(2, '0');
        setDateStr(`${year}-${month}-${day} ${hours}:${minutes}:${seconds}`);
    }
  }, [isOpen]);

  const handleDownload = async () => {
    if (!cardRef.current) return;
    setIsGenerating(true);
    try {
      // Small delay to ensure rendering and image loading
      await new Promise(r => setTimeout(r, 500));
      
      const canvas = await html2canvas(cardRef.current, {
        backgroundColor: "#000000",
        scale: 2, // High res
        logging: true,
        useCORS: true, // For cross-origin images
        allowTaint: true,
      });
      
      const link = document.createElement("a");
      const timestamp = new Date().getTime();
      link.download = `cuantum-position-${displaySymbol.replace('/', '-')}-${timestamp}.png`;
      link.href = canvas.toDataURL("image/png");
      link.click();
    } catch (err) {
      console.error("Failed to generate image", err);
      alert("Failed to generate image: " + err.message);
    } finally {
      setIsGenerating(false);
    }
  };

  if (!isOpen) {
    return (
      <button 
        onClick={() => setIsOpen(true)}
        className="p-2 bg-white/5 hover:bg-white/10 rounded-full transition-colors text-gray-400 hover:text-white"
        title="Share Position"
      >
        <Share2 className="w-4 h-4" />
      </button>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
      <div className="bg-[#15211A] border border-white/10 rounded-2xl w-full max-w-md flex flex-col max-h-[90vh]">
        
        {/* Header */}
        <div className="p-4 border-b border-white/10 flex justify-between items-center">
          <h3 className="font-bold text-lg">Share Position</h3>
          <button onClick={() => setIsOpen(false)} className="text-gray-400 hover:text-white">
            <X className="w-6 h-6" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="p-6 overflow-y-auto flex-1 flex flex-col items-center gap-6">
          
          {/* The Card to Capture */}
          <div 
            ref={cardRef}
            className="w-full aspect-[4/5] bg-black text-white relative overflow-hidden flex flex-col select-none"
            style={{ 
               background: "#000000", // Pure black background like Binance
               boxShadow: "0 20px 50px rgba(0,0,0,0.5)"
            }}
          >
            {/* Background Silhouette Logo */}
            <div className="absolute top-[-10%] right-[-30%] w-[100%] h-[100%] opacity-10 pointer-events-none transform rotate-12">
                 <img src="/images/logo-icon.png" alt="" className="w-full h-full object-contain" />
            </div>

            {/* Top Bar: User Info */}
            <div className="p-6 flex items-center gap-3 z-10 relative">
                <div 
                    className="w-10 h-10 rounded-full border flex items-center justify-center overflow-hidden"
                    style={{ borderColor: '#374151', backgroundColor: '#111827' }}
                >
                    {/* User Avatar Placeholder or Logo */}
                     <img src="/images/logo-icon.png" alt="User" className="w-6 h-6 object-contain" />
                </div>
                <div>
                    <div className="font-bold text-base text-white tracking-wide uppercase">{userName || "Cuantum User"}</div>
                    <div className="text-xs font-mono" style={{ color: '#9ca3af' }}>{dateStr}</div>
                </div>
            </div>

            {/* Main Content */}
            <div className="px-6 pt-2 pb-6 flex-1 z-10 flex flex-col justify-center relative">
                
                {/* Symbol + Perpetual */}
                <div className="flex flex-col mb-5">
                    <div className="flex items-center gap-2 mb-1">
                        <img src={coinIcon} alt={displaySymbol} className="w-6 h-6 object-contain" />
                        <span className="text-2xl font-bold text-white">{displaySymbol.replace('/', '')}</span>
                        <span className="text-lg text-white font-normal">Perpetual</span>
                    </div>
                    <div className="flex items-center gap-2 pl-[32px]"> {/* align with text */}
                        <span 
                            className="text-base font-bold"
                            style={{ color: isBuy ? '#2ebd85' : '#f6465d' }}
                        >
                            {isBuy ? 'Long' : 'Short'}
                        </span>
                        <span className="text-base" style={{ color: '#6b7280' }}>|</span>
                        <span className="text-base" style={{ color: '#9ca3af' }}>{leverage}x</span>
                    </div>
                </div>

                {/* Big PnL Value */}
                <div className="flex items-baseline gap-2 mb-8">
                    <div 
                        className="text-5xl font-bold tracking-tight"
                        style={{ color: pnlPercent >= 0 ? '#2ebd85' : '#f6465d' }}
                    >
                        {pnlPercent >= 0 ? '+' : ''}{formatNumber(pnlPercent)}%
                    </div>
                    {/* <div className="text-xl font-bold text-white">USDT</div> */}
                </div>

                {/* Grid Stats */}
                <div className="grid grid-cols-2 gap-8">
                    <div>
                        <div className="text-xs mb-1" style={{ color: '#6b7280' }}>Entry Price</div>
                        <div className="text-xl font-mono text-white">{formatNumber(entryPrice)}</div>
                    </div>
                    <div>
                        <div className="text-xs mb-1" style={{ color: '#6b7280' }}>Last Price</div>
                        <div className="text-xl font-mono text-white">{formatNumber(markPrice)}</div>
                    </div>
                </div>
            </div>

            {/* Footer */}
            <div 
                className="mt-auto p-4 flex items-center justify-between z-10 relative overflow-hidden"
                style={{ backgroundColor: "#B6F26F", color: '#000000' }}
            >
                <div className="z-10 flex flex-col justify-center">
                     <div className="font-bold text-xs mb-0.5 flex items-center gap-1">
                        Referral Code: <span className="font-black text-sm">{referralCode || '---'}</span>
                     </div>
                     <div className="text-[10px] leading-tight opacity-90 max-w-[180px]">
                        Scan to join Cuantum and copy top strategies instantly.
                     </div>
                </div>
                
                <div className="p-1.5 rounded-lg z-10 shadow-lg" style={{ backgroundColor: '#ffffff' }}>
                    <QRCodeSVG 
                        value={`${typeof window !== 'undefined' ? window.location.origin : 'https://cuantum.io'}/register?ref=${referralCode}`}
                        size={56}
                        level="M"
                    />
                </div>

                {/* Dot Pattern Overlay */}
                <div 
                    className="absolute inset-0 opacity-15 pointer-events-none" 
                    style={{ 
                        backgroundImage: "radial-gradient(#000 1.5px, transparent 1.5px)", 
                        backgroundSize: "12px 12px" 
                    }}
                ></div>
            </div>
          </div>

          {/* Action Button */}
          <button 
            onClick={handleDownload}
            disabled={isGenerating}
            className="w-full py-3 bg-gradient-to-r from-green-500 to-emerald-600 hover:from-green-400 hover:to-emerald-500 rounded-xl font-bold flex items-center justify-center gap-2 transition-all shadow-lg shadow-green-900/20"
          >
            {isGenerating ? (
               <span className="animate-pulse">Generating...</span>
            ) : (
                <>
                    <Download className="w-5 h-5" />
                    Save Image
                </>
            )}
          </button>

        </div>
      </div>
    </div>
  );
}

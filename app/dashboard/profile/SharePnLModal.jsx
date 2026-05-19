"use client";

import { useRef, useState, useEffect } from "react";
import html2canvas from "html2canvas";
import { QRCodeSVG } from "qrcode.react";
import { X, Share2, Download, TrendingUp, Wallet, History } from "lucide-react";
import Image from "next/image";

function formatNumber(num, decimals = 2) {
  if (!num && num !== 0) return "-";
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  }).format(num);
}

export default function SharePnLModal({ title, pnl, referralCode, userName }) {
  const [isOpen, setIsOpen] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const cardRef = useRef(null);

  const isPositive = pnl >= 0;
  const isToday = title.toLowerCase().includes('today');
  
  const [dateStr, setDateStr] = useState("");
  
  // Set date on mount to access window/locale
  useEffect(() => {
    if (isOpen) {
        const now = new Date();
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
      const safeTitle = title.toLowerCase().replace(/[^a-z0-9]/g, '-');
      const timestamp = new Date().getTime();
      link.download = `cuantum-${safeTitle}-${timestamp}.png`;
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
        className="absolute bottom-4 right-4 p-2 bg-white/5 hover:bg-white/10 rounded-full transition-colors text-gray-400 hover:text-white z-20"
        title={`Share ${title}`}
      >
        <Share2 className="w-5 h-5" />
      </button>
    );
  }

  // --- Dynamic Styles ---
  const accentColor = isToday ? "#B6F26F" : "#3B82F6"; // Green vs Blue
  const gradientBg = isToday 
    ? "linear-gradient(145deg, #0a0a0a 0%, #1a1a1a 100%)"
    : "linear-gradient(145deg, #0a0a0a 0%, #0f172a 100%)"; // Slightly blueish for Cumulative
  
  const GlowTop = isToday ? "bg-[#B6F26F]/5" : "bg-blue-500/5";
  const GlowBottom = isToday ? "bg-blue-500/5" : "bg-purple-500/5";
  
  const Icon = isToday ? TrendingUp : Wallet;
  const BgIcon = isToday ? TrendingUp : History;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
      <div className="bg-[#15211A] border border-white/10 rounded-2xl w-full max-w-md flex flex-col max-h-[90vh]">
        
        {/* Header */}
        <div className="p-4 border-b border-white/10 flex justify-between items-center">
          <h3 className="font-bold text-lg">Share {title}</h3>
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
               background: "#000000",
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
            <div className="px-6 pt-2 pb-6 flex-1 z-10 flex flex-col justify-center items-center text-center">
                {/* Title Header */}
                <div className="flex items-center justify-center gap-2 mb-6">
                     <Icon className="w-5 h-5" style={{ color: isToday ? '#B6F26F' : '#60A5FA' }} />
                    <div className="text-lg font-bold uppercase tracking-widest" style={{ color: '#d1d5db' }}>{title}</div>
                </div>

                {/* Big PnL */}
                <div 
                    className="text-5xl font-black tracking-tighter mb-1"
                    style={{ color: isPositive ? '#2ebd85' : '#f6465d' }}
                >
                    {isPositive ? '+' : ''}{formatNumber(pnl)}
                </div>
                <div className="text-lg font-bold font-mono" style={{ color: '#6b7280' }}>USD</div>

                {/* Motivation/Tagline */}
                <div className="mt-8 max-w-[85%] text-xs italic" style={{ color: '#9ca3af' }}>
                    {isToday 
                        ? (isPositive ? "Consistent gains with Cuantum automated strategies." : "Market volatility managed by Cuantum bots.")
                        : "Building long-term wealth with automated crypto trading."
                    }
                </div>
            </div>

            {/* Footer / Referral */}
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
            className={`w-full py-3 bg-gradient-to-r rounded-xl font-bold flex items-center justify-center gap-2 transition-all shadow-lg ${
                isToday 
                ? "from-green-500 to-emerald-600 hover:from-green-400 hover:to-emerald-500 shadow-green-900/20"
                : "from-blue-500 to-indigo-600 hover:from-blue-400 hover:to-indigo-500 shadow-blue-900/20"
            }`}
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

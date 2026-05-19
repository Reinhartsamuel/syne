"use client";
import { useState } from "react";
import { ChevronDown } from "lucide-react";

export default function Accordion() {
  const [openIndex, setOpenIndex] = useState(null);

  const toggleAccordion = (index) => {
    setOpenIndex(openIndex === index ? null : index);
  };

  const items = [
    {
      title: "What is CUANTUM?",
      content:
        "A personal algo-bot platform where you deploy strategies built by traders, run them on your own exchange accounts, and monitor everything in real time.",
    },
    {
      title: "Do I need to code?",
      content:
        "No. You can select strategies from the library and deploy as a bot.",
    },
    {
      title: "How do I start?",
      content:
        "Connect exchange → pick a strategy → configure bot → go live → monitor transactions & balances.",
    },
    {
      title: "How does profit-sharing work?",
      content:
        "You only pay when you profit. (Exact calculation follows your platform T&C.)",
    },
    {
      title: "Can I verify every trade?",
      content:
        "Yes — transactions include time, symbol, side, qty, price, status, tag, venue order ID",
    },
        {
      title: "Who is CUANTUM for?",
      content:
        "Intermediate & pro traders who care about strategy quality, execution transparency, and operational control.",
    },
  ];

  return (
    <div className="w-full space-y-4">
      {items.map((item, index) => (
        <div
          key={index}
          className={`border rounded-2xl overflow-hidden backdrop-blur-xl transition-all duration-300 ${
            openIndex === index 
              ? "bg-[#15211A]/80 border-[#B6F26F]/30 shadow-[0_0_20px_rgba(182,242,111,0.05)]" 
              : "bg-[#15211A]/40 border-white/5 hover:border-[#B6F26F]/20 hover:bg-[#15211A]/60"
          }`}
        >
          <button
            onClick={() => toggleAccordion(index)}
            className={`w-full flex justify-between items-center px-6 py-5 text-left font-bold text-lg md:text-xl transition-colors ${
              openIndex === index ? "text-[#B6F26F]" : "text-white hover:text-[#B6F26F]"
            }`}
          >
            <span>{item.title}</span>
            <ChevronDown
              className={`w-5 h-5 transition-transform duration-300 ${
                openIndex === index ? "rotate-180 text-[#B6F26F]" : "text-gray-400"
              }`}
            />
          </button>

          <div
            className={`transition-all duration-300 overflow-hidden ${
              openIndex === index ? "max-h-40 opacity-100" : "max-h-0 opacity-0"
            }`}
          >
            <div className="px-6 pb-6 text-gray-300 leading-relaxed border-t border-white/5 pt-4">{item.content}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

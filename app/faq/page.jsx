"use client";

import Accordion from "../../src/components/ui/Accordion";

export default function FAQ() {
  return (
    <div className="bg-exchange min-h-screen text-white pt-24 pb-12">
      <div className="container mx-auto px-4 max-w-4xl">
        <h1 className="text-5xl font-bold mb-4 text-center">Frequently Asked <span className="text-[#B6F26F]">Questions</span></h1>
        <p className="text-xl text-gray-400 text-center mb-12 max-w-2xl mx-auto">
          Everything you need to know about the Cuantum protocol, trading strategies, and managing your account.
        </p>
        
        <div className="bg-[#15211A]/40 backdrop-blur-xl border border-white/5 rounded-3xl p-6 md:p-10">
          <Accordion />
        </div>
      </div>
    </div>
  );
}

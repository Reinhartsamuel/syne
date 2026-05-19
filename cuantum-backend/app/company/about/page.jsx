"use client";

import { CheckCircle2 } from "lucide-react";

export default function About() {
  return (
    <div className="bg-exchange min-h-screen text-white pt-24 pb-12">
      <div className="container mx-auto px-4 max-w-4xl">
        <h1 className="text-5xl font-bold mb-8 text-center">About <span className="text-[#B6F26F]">Cuantum</span></h1>
        
        <div className="space-y-12 text-gray-300 leading-relaxed">
          
          <section className="text-center max-w-3xl mx-auto">
            <p className="text-xl">
              Cuantum is a cutting-edge automated trading platform designed to bridge the gap between institutional-grade strategies and individual traders.
            </p>
          </section>

          <div className="grid md:grid-cols-2 gap-8">
             <div className="bg-[#15211A] p-8 rounded-2xl border border-white/5">
                <h3 className="text-2xl font-bold text-white mb-4">Our Mission</h3>
                <p>
                  To democratize access to sophisticated trading algorithms, enabling anyone to participate in the crypto markets with the tools previously reserved for hedge funds.
                </p>
             </div>
             <div className="bg-[#15211A] p-8 rounded-2xl border border-white/5">
                <h3 className="text-2xl font-bold text-white mb-4">Our Vision</h3>
                <p>
                  A world where financial freedom is accessible through transparent, automated, and secure trading technologies.
                </p>
             </div>
          </div>

          <section>
            <h2 className="text-3xl font-bold text-white mb-6 text-center">Why Choose Cuantum?</h2>
            <div className="grid md:grid-cols-3 gap-6">
              {[
                "Non-Custodial Security",
                "Proven Strategies",
                "24/7 Automation",
                "Multi-Exchange Support",
                "Real-time Analytics",
                "Transparent Fees"
              ].map((item, idx) => (
                <div key={idx} className="flex items-center gap-3 bg-[#101F19] p-4 rounded-lg border border-[#B6F26F]/20">
                  <CheckCircle2 className="text-[#B6F26F]" size={20} />
                  <span className="font-semibold text-white">{item}</span>
                </div>
              ))}
            </div>
          </section>

        </div>
      </div>
    </div>
  );
}

"use client";

import { useState } from "react";
import Accordion from "../src/components/ui/Accordion";
import { MousePointerClick, Clock, ShieldCheck, CircleDollarSign, TrendingUp } from "lucide-react";

export default function Page() {
  const [activeExchange, setActiveExchange] = useState(null);

  return (
    <>
      {/* HERO SECTION */}
      <section className="flex overflow-hidden relative flex-col justify-center min-h-screen bg-general">
        {/* Web3 Background Elements */}
        <div className="overflow-hidden absolute top-0 left-0 w-full h-full pointer-events-none">
           <div className="absolute top-[-10%] left-[20%] w-[500px] h-[500px] bg-[#B6F26F] opacity-[0.15] blur-[150px] rounded-full mix-blend-screen animate-pulse duration-3000"></div>
           <div className="absolute bottom-[-10%] right-[10%] w-[400px] h-[400px] bg-[#0F493D] opacity-[0.2] blur-[120px] rounded-full mix-blend-screen"></div>
           {/* Grid Pattern Overlay */}
           <div className="absolute inset-0 bg-grid-pattern opacity-[0.03] bg-repeat"></div>
        </div>

        <div className="container mx-auto px-4 py-20 relative z-[2] text-center text-white">
          <div className="inline-block px-4 py-1.5 rounded-full border border-[#B6F26F]/30 bg-[#B6F26F]/5 text-[#B6F26F] text-xs font-bold tracking-widest uppercase mb-8 backdrop-blur-sm shadow-[0_0_15px_rgba(182,242,111,0.2)]">
          INSTITUTIONAL-GRADE ALGORITHMIC EXECUTION
          </div>
          
          <h1 className="mx-auto mb-8 max-w-5xl text-5xl font-bold tracking-tight leading-tight md:text-7xl">
            Deploy Proven Strategies. <br />
            <span className="text-transparent bg-clip-text bg-gradient-to-r from-[#fff] via-[#B6F26F] to-[#fff] animate-gradient-x">Automate Your Edge.</span>
          </h1>
          
          <div className="mx-auto mb-12 w-full max-w-3xl">
            <p className="text-lg font-light leading-relaxed text-gray-300 md:text-xl">
              Access a curated library of rigorously backtested quantitative strategies. <span className="font-medium text-white">Execute them directly on your own exchange accounts</span> with full non-custodial control.
            </p>
          </div>
          
          <div className="flex flex-col gap-6 justify-center mb-20 sm:flex-row">
            <a href="/strategies" className="btn-primary shadow-[0_0_20px_rgba(182,242,111,0.4)] hover:shadow-[0_0_30px_rgba(182,242,111,0.6)] transition-all duration-300 transform hover:-translate-y-1">
              Explore Strategies
            </a>
            <a href="/login" className="px-8 py-3.5 rounded-full border border-white/10 bg-white/5 backdrop-blur-md hover:bg-white/10 hover:border-[#B6F26F]/50 transition-all duration-300 text-white font-semibold min-w-[180px] shadow-lg">
              Connect Exchange
            </a>
          </div>

          {/* Hero Image with Glass Effect Container */}
          <div className="w-full max-w-6xl mx-auto p-2 rounded-[2rem] bg-gradient-to-b from-white/10 to-transparent backdrop-blur-sm border border-white/5">
            <div className="w-full bg-[#0b1210] border border-[#2A3F35] rounded-[1.8rem] aspect-[16/9] shadow-2xl relative overflow-hidden group">
               <div className="absolute inset-0 bg-gradient-to-tr from-[#B6F26F]/5 to-transparent z-10 pointer-events-none"></div>
               <img 
                 src="/images/img-home-dark2.jpg" 
                 alt="Cuantum Dashboard" 
                 className="object-cover w-full h-full opacity-90 transition duration-1000 ease-out group-hover:opacity-100 group-hover:scale-105"
               />
               <div className="absolute inset-0 bg-gradient-to-t from-[#0b1210] via-transparent to-transparent opacity-80"></div>
            </div>
          </div>

          {/* 3 Feature Cards with Glassmorphism */}
          <div className="grid md:grid-cols-3 gap-6 max-w-5xl mx-auto mt-10 md:mt-[-80px] relative z-20 px-4">
            <div className="bg-[#15211A]/80 backdrop-blur-xl border border-white/5 p-8 rounded-2xl text-center hover:border-[#B6F26F]/50 transition duration-500 hover:shadow-[0_10px_40px_-10px_rgba(182,242,111,0.15)] group hover:-translate-y-2">
              <div className="w-12 h-12 mx-auto mb-4 rounded-full bg-[#B6F26F]/10 flex items-center justify-center group-hover:bg-[#B6F26F] transition-all duration-500">
                <svg className="w-6 h-6 text-[#B6F26F] group-hover:text-[#15211A]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 6V4m0 2a2 2 0 100 4m0-4a2 2 0 110 4m-6 8a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4m6 6v10m6-2a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4"></path></svg>
              </div>
              <h3 className="text-xl font-bold mb-2 text-white group-hover:text-[#B6F26F] transition">Curated<br/>Marketplace</h3>
              <p className="text-sm text-gray-400">Access rigorously designed, rule-based quantitative strategies.
No signal groups. No discretionary trading.
Every strategy is defined by logic, not personality.</p>
            </div>
            <div className="bg-[#15211A]/80 backdrop-blur-xl border border-white/5 p-8 rounded-2xl text-center hover:border-[#B6F26F]/50 transition duration-500 hover:shadow-[0_10px_40px_-10px_rgba(182,242,111,0.15)] group hover:-translate-y-2">
              <div className="w-12 h-12 mx-auto mb-4 rounded-full bg-[#B6F26F]/10 flex items-center justify-center group-hover:bg-[#B6F26F] transition-all duration-500">
                <svg className="w-6 h-6 text-[#B6F26F] group-hover:text-[#15211A]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M13 10V3L4 14h7v7l9-11h-7z"></path></svg>
              </div>
              <h3 className="text-xl font-bold mb-2 text-white group-hover:text-[#B6F26F] transition">Non-Custodial<br/>Execution</h3>
              <p className="text-sm text-gray-400">Your funds never leave your exchange.
Cuantum executes trades using API permissions you control — with no withdrawal access and no asset custody.</p>
            </div>
            <div className="bg-[#15211A]/80 backdrop-blur-xl border border-white/5 p-8 rounded-2xl text-center hover:border-[#B6F26F]/50 transition duration-500 hover:shadow-[0_10px_40px_-10px_rgba(182,242,111,0.15)] group hover:-translate-y-2">
              <div className="w-12 h-12 mx-auto mb-4 rounded-full bg-[#B6F26F]/10 flex items-center justify-center group-hover:bg-[#B6F26F] transition-all duration-500">
                <svg className="w-6 h-6 text-[#B6F26F] group-hover:text-[#15211A]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"></path></svg>
              </div>
              <h3 className="text-xl font-bold mb-2 text-white group-hover:text-[#B6F26F] transition">Forensic<br/>Transparency</h3>
              <p className="text-sm text-gray-400">Every entry, exit, stop-loss, and take-profit is logged in real time.
Review execution down to the millisecond — without blind spots.</p>
            </div>
          </div>
        </div>
      </section>

      {/* ACCESS THE EDGE SECTION */}
      <section className="bg-[#0D1412] py-24 text-white relative">
        <div className="absolute right-0 top-1/2 -translate-y-1/2 w-[600px] h-[600px] bg-[#B6F26F] opacity-[0.05] blur-[150px] rounded-full pointer-events-none"></div>
        
        <div className="container relative z-10 px-4 mx-auto max-w-6xl">
          <div className="grid gap-16 items-center lg:grid-cols-2">
            <div>
              <div className="inline-block px-4 py-1 rounded-full border border-white/10 text-sm mb-6 bg-white/5 backdrop-blur-sm text-[#B6F26F]">
                3 Simple Steps
              </div>
              <h2 className="mb-8 text-4xl font-bold leading-tight md:text-5xl">
                From Strategy to <br/>
                <span className="text-transparent bg-clip-text bg-gradient-to-r from-[#B6F26F] to-white">Execution</span> in Minutes
              </h2>
              <p className="mb-8 text-lg font-light leading-relaxed text-gray-400">
                You don’t need to write code or manage infrastructure.
Cuantum bridges institutional-grade quantitative strategies with your personal exchange accounts — seamlessly and securely.
              </p>
            </div>
            <div className="flex flex-col gap-5">
              <div className="bg-[#15211A]/60 backdrop-blur-md border border-white/5 p-6 rounded-2xl flex items-center justify-between hover:border-[#B6F26F] transition-all duration-300 cursor-pointer group shadow-lg hover:shadow-[0_0_20px_rgba(182,242,111,0.1)]">
                <div className="flex gap-4 items-center">
                  <div className="w-10 h-10 rounded-full bg-[#B6F26F]/20 flex items-center justify-center text-[#B6F26F] group-hover:bg-[#B6F26F] group-hover:text-black transition">1</div>
                  <span className="text-xl font-bold transition group-hover:text-white">Select Your Strategy</span>
                </div>
                <span className="text-[#B6F26F] text-sm opacity-80">Browse by Strategy Type or Market Regime</span>
              </div>
              
              <div className="bg-[#15211A]/60 backdrop-blur-md border border-white/5 p-6 rounded-2xl flex items-center justify-between hover:border-[#B6F26F] transition-all duration-300 cursor-pointer group shadow-lg hover:shadow-[0_0_20px_rgba(182,242,111,0.1)]">
                <div className="flex gap-4 items-center">
                   <div className="w-10 h-10 rounded-full bg-[#B6F26F]/20 flex items-center justify-center text-[#B6F26F] group-hover:bg-[#B6F26F] group-hover:text-black transition">2</div>
                   <div className="block">
                      <span className="block text-xl font-bold">Configure Risk Controls</span>
                   </div>
                </div>
                <span className="text-sm text-gray-400">Set leverage, exposure limits, and drawdown rules</span>
              </div>

              <div className="bg-[#15211A]/60 backdrop-blur-md border border-white/5 p-6 rounded-2xl flex items-center justify-between hover:border-[#B6F26F] transition-all duration-300 cursor-pointer group shadow-lg hover:shadow-[0_0_20px_rgba(182,242,111,0.1)]">
                 <div className="flex gap-4 items-center">
                  <div className="w-10 h-10 rounded-full bg-[#B6F26F]/20 flex items-center justify-center text-[#B6F26F] group-hover:bg-[#B6F26F] group-hover:text-black transition">3</div>
                  <span className="text-xl font-bold transition group-hover:text-white">Automate & Audit Execution</span>
                </div>
                <span className="text-[#B6F26F] text-sm opacity-80">24/7 rule-based execution with full audit logs</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* WHAT CUANTUM DOES SECTION */}
      <section className="bg-[#0b1210] py-24 text-white border-t border-white/5 relative overflow-hidden">
         {/* Background Elements */}
         <div className="absolute inset-0 bg-grid-pattern opacity-[0.02] bg-repeat pointer-events-none"></div>
         
        <div className="container relative z-10 px-4 mx-auto max-w-6xl">
          <div className="grid gap-12 items-stretch lg:grid-cols-2">
            {/* Left Col */}
            <div className="bg-[#15211A]/40 backdrop-blur-xl border border-white/5 rounded-3xl p-8 md:p-12 h-full hover:border-white/10 transition duration-500">
              <h3 className="mb-10 text-3xl font-bold">The Cuantum Advantage</h3>
              <div className="space-y-8">
                <div className="group">
                    <h4 className="font-bold text-lg mb-2 text-white group-hover:text-[#B6F26F] transition">Battle-Tested Strategy Logic</h4>
                    <p className="text-sm leading-relaxed text-gray-400 transition group-hover:text-gray-300">Move beyond signal groups and discretionary calls.
Deploy quantitative strategies designed to perform across real market volatility.</p>
                </div>
                <div className="w-full h-[1px] bg-gradient-to-r from-white/10 to-transparent"></div>
                
                <div className="group">
                    <h4 className="font-bold text-lg mb-2 text-white group-hover:text-[#B6F26F] transition">Emotionless, Rule-Based Execution</h4>
                    <p className="text-sm leading-relaxed text-gray-400 transition group-hover:text-gray-300">Eliminate execution bias, hesitation, and reactive trading.
Every action follows predefined logic — consistently and precisely.</p>
                </div>
                <div className="w-full h-[1px] bg-gradient-to-r from-white/10 to-transparent"></div>

                <div className="group">
                    <h4 className="font-bold text-lg mb-2 text-white group-hover:text-[#B6F26F] transition">Unified Trading Command Center</h4>
                    <p className="text-sm leading-relaxed text-gray-400 transition group-hover:text-gray-300">Monitor and manage Binance, Bybit, OKX, and Bitget accounts from a single professional dashboard.</p>
                </div>
                <div className="w-full h-[1px] bg-gradient-to-r from-white/10 to-transparent"></div>

                <div className="group">
                    <h4 className="font-bold text-lg mb-2 text-white group-hover:text-[#B6F26F] transition">Zero-Trust, Non-Custodial Architecture</h4>
                    <p className="text-sm leading-relaxed text-gray-400 transition group-hover:text-gray-300">Cuantum never holds user funds.
Assets remain on your exchange — we provide execution infrastructure, not custody.</p>
                </div>
              </div>
            </div>

            {/* Right Col - Image */}
            <div className="bg-[#15211A]/40 backdrop-blur-xl border border-white/5 rounded-3xl p-4 h-full flex items-center justify-center overflow-hidden relative group">
               <div className="absolute inset-0 bg-gradient-to-br from-[#B6F26F]/10 to-transparent opacity-0 group-hover:opacity-100 transition duration-700"></div>
               <img src="/images/img-service-1.jpg" alt="Cuantum Features" className="rounded-2xl w-full h-full object-cover opacity-80 group-hover:opacity-100 group-hover:scale-[1.02] transition duration-700" />
            </div>
          </div>
        </div>
      </section>

      {/* ABOUT CUANTUM */}
      <section className="relative py-24 text-white bg-general">
        <div className="absolute top-0 left-0 w-full h-px bg-gradient-to-r from-transparent to-transparent via-white/10"></div>
        <div className="container relative z-10 px-4 mx-auto max-w-4xl text-center">
            <div className="inline-block px-6 py-2 rounded-full border border-white/10 text-sm mb-8 bg-white/5 backdrop-blur-sm shadow-[0_0_15px_rgba(255,255,255,0.05)]">
                About Cuantum
            </div>
            <h2 className="mb-10 text-4xl font-bold tracking-tight md:text-5xl">Built for Traders. Not Speculators.</h2>
            <p className="text-lg font-light leading-relaxed text-gray-300 md:text-xl">
Most platforms sell promises. We build infrastructure for disciplined execution.
                <br/><br/>
                <span className="block relative my-8 text-2xl font-semibold text-white">
                   <span className="absolute -inset-4 bg-[#B6F26F]/5 blur-xl rounded-full"></span>
                   <span className="relative">Cuantum exists to make quantitative trading accessible — without compromising discipline, control, or transparency.</span>
                </span>
                <br/>
                You shouldn’t need a PhD in mathematics or hedge-fund infrastructure to trade systematically.
Cuantum connects you with proven strategy logic and provides the execution layer to run it securely on your own exchange accounts.
                <br/><br/>
                <span className="text-[#B6F26F]">Profit-aligned incentives — </span> Cuantum succeeds by delivering reliable execution, not by taking custody or trading against users.
            </p>
        </div>
      </section>

      {/* BENEFITS SECTION */}
      <section className="bg-[#0b1210] py-24 text-white relative">
         <div className="absolute inset-0 bg-[radial-gradient(circle_at_center,_var(--tw-gradient-stops))] from-[#15211A] to-[#0b1210] opacity-50"></div>
        <div className="container relative z-10 px-4 mx-auto max-w-6xl">
            <div className="mb-16 text-center">
                <div className="inline-block px-6 py-2 rounded-full border border-white/10 text-sm mb-6 bg-white/5 backdrop-blur-sm text-[#B6F26F]">
                    Unlock the Edge
                </div>
                <h2 className="text-4xl font-bold md:text-5xl">Core Benefits</h2>
            </div>
            
            <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
                <div className="bg-[#15211A]/40 backdrop-blur-md border border-white/5 p-8 rounded-2xl text-center hover:border-[#B6F26F]/50 transition duration-300 group hover:bg-[#15211A]/60 hover:-translate-y-1 hover:shadow-[0_10px_30px_-10px_rgba(182,242,111,0.1)]">
                    <div className="w-16 h-16 mx-auto mb-6 rounded-full bg-[#B6F26F]/10 flex items-center justify-center group-hover:bg-[#B6F26F] transition-all duration-500 shadow-[0_0_15px_rgba(182,242,111,0.2)] group-hover:shadow-[0_0_25px_rgba(182,242,111,0.5)]">
                        <MousePointerClick className="w-8 h-8 text-[#B6F26F] group-hover:text-[#15211A] transition-colors duration-500" />
                    </div>
                    <h3 className="text-xl font-bold mb-3 text-white group-hover:text-[#B6F26F] transition">No Coding<br/>Required</h3>
                    <p className="text-sm text-gray-400">Institutional-grade execution tools — without building systems or managing infrastructure.</p>
                </div>
                <div className="bg-[#15211A]/40 backdrop-blur-md border border-white/5 p-8 rounded-2xl text-center hover:border-[#B6F26F]/50 transition duration-300 group hover:bg-[#15211A]/60 hover:-translate-y-1 hover:shadow-[0_10px_30px_-10px_rgba(182,242,111,0.1)]">
                    <div className="w-16 h-16 mx-auto mb-6 rounded-full bg-[#B6F26F]/10 flex items-center justify-center group-hover:bg-[#B6F26F] transition-all duration-500 shadow-[0_0_15px_rgba(182,242,111,0.2)] group-hover:shadow-[0_0_25px_rgba(182,242,111,0.5)]">
                        <Clock className="w-8 h-8 text-[#B6F26F] group-hover:text-[#15211A] transition-colors duration-500" />
                    </div>
                    <h3 className="text-xl font-bold mb-3 text-white group-hover:text-[#B6F26F] transition">24/7<br/>Execution Reliability</h3>
                    <p className="text-sm text-gray-400">Markets run continuously.
Your strategies execute continuously — without downtime or manual intervention.</p>
                </div>
                <div className="bg-[#15211A]/40 backdrop-blur-md border border-white/5 p-8 rounded-2xl text-center hover:border-[#B6F26F]/50 transition duration-300 group hover:bg-[#15211A]/60 hover:-translate-y-1 hover:shadow-[0_10px_30px_-10px_rgba(182,242,111,0.1)]">
                    <div className="w-16 h-16 mx-auto mb-6 rounded-full bg-[#B6F26F]/10 flex items-center justify-center group-hover:bg-[#B6F26F] transition-all duration-500 shadow-[0_0_15px_rgba(182,242,111,0.2)] group-hover:shadow-[0_0_25px_rgba(182,242,111,0.5)]">
                        <ShieldCheck className="w-8 h-8 text-[#B6F26F] group-hover:text-[#15211A] transition-colors duration-500" />
                    </div>
                    <h3 className="text-xl font-bold mb-3 text-white group-hover:text-[#B6F26F] transition">Built-In<br/>Risk Management</h3>
                    <p className="text-sm text-gray-400">Hard stops, drawdown limits, and exposure controls enforced at the system level.</p>
                </div>
                <div className="bg-[#15211A]/40 backdrop-blur-md border border-white/5 p-8 rounded-2xl text-center hover:border-[#B6F26F]/50 transition duration-300 lg:col-span-1.5 lg:ml-auto group hover:bg-[#15211A]/60 hover:-translate-y-1 hover:shadow-[0_10px_30px_-10px_rgba(182,242,111,0.1)]">
                    <div className="w-16 h-16 mx-auto mb-6 rounded-full bg-[#B6F26F]/10 flex items-center justify-center group-hover:bg-[#B6F26F] transition-all duration-500 shadow-[0_0_15px_rgba(182,242,111,0.2)] group-hover:shadow-[0_0_25px_rgba(182,242,111,0.5)]">
                        <CircleDollarSign className="w-8 h-8 text-[#B6F26F] group-hover:text-[#15211A] transition-colors duration-500" />
                    </div>
                    <h3 className="text-xl font-bold mb-3 text-white group-hover:text-[#B6F26F] transition">Transparent<br/>Pricing</h3>
                    <p className="text-sm text-gray-400">Clear subscription tiers with no hidden fees and no performance skimming.</p>
                </div>
                <div className="bg-[#15211A]/40 backdrop-blur-md border border-white/5 p-8 rounded-2xl text-center hover:border-[#B6F26F]/50 transition duration-300 lg:col-span-1.5 lg:mr-auto group hover:bg-[#15211A]/60 hover:-translate-y-1 hover:shadow-[0_10px_30px_-10px_rgba(182,242,111,0.1)]">
                    <div className="w-16 h-16 mx-auto mb-6 rounded-full bg-[#B6F26F]/10 flex items-center justify-center group-hover:bg-[#B6F26F] transition-all duration-500 shadow-[0_0_15px_rgba(182,242,111,0.2)] group-hover:shadow-[0_0_25px_rgba(182,242,111,0.5)]">
                        <TrendingUp className="w-8 h-8 text-[#B6F26F] group-hover:text-[#15211A] transition-colors duration-500" />
                    </div>
                    <h3 className="text-xl font-bold mb-3 text-white group-hover:text-[#B6F26F] transition">Sustainable<br/>Monetization Model</h3>
                    <p className="text-sm text-gray-400">A subscription-based model aligned with long-term usage, not short-term trading volume.</p>
                </div>
            </div>
        </div>
      </section>

      {/* MANAGE ALL EXCHANGES */}
      <section className="overflow-hidden relative py-24 text-white bg-general">
        <div className="absolute inset-0 bg-grid-pattern opacity-[0.02] bg-repeat pointer-events-none"></div>
        <div className="container relative z-10 px-4 mx-auto text-center">
            <h2 className="mb-6 text-4xl font-bold md:text-5xl">Manage All Your Exchanges from One Interface</h2>
            <p className="mb-20 text-lg text-gray-400">Connect once and manage execution across exchanges — strategies, positions, balances, and activity — in a single control layer.</p>
            
            <div className="relative w-full max-w-4xl mx-auto h-[600px]">
                {/* SVG Connecting Lines */}
                <div className="absolute inset-0 z-0">
                     <svg className="w-full h-full" viewBox="0 0 800 600" fill="none" xmlns="http://www.w3.org/2000/svg">
                        {/* Top Stem */}
                        <path 
                          d="M400 244 L 400 200" 
                          stroke={activeExchange === 'binance' || activeExchange === 'bybit' ? "#B6F26F" : "white"} 
                          strokeOpacity={activeExchange === 'binance' || activeExchange === 'bybit' ? "1" : "0.3"} 
                          strokeWidth={activeExchange === 'binance' || activeExchange === 'bybit' ? "4" : "3"}
                          className="transition-all duration-300"
                        />
                        {/* Top Branches */}
                        <path 
                          d="M250 148 C 250 200, 380 200, 400 200" 
                          stroke={activeExchange === 'binance' ? "#B6F26F" : "white"} 
                          strokeOpacity={activeExchange === 'binance' ? "1" : "0.3"} 
                          strokeWidth={activeExchange === 'binance' ? "4" : "3"}
                          className="transition-all duration-300"
                        />
                        <path 
                          d="M550 148 C 550 200, 420 200, 400 200" 
                          stroke={activeExchange === 'bybit' ? "#B6F26F" : "white"} 
                          strokeOpacity={activeExchange === 'bybit' ? "1" : "0.3"} 
                          strokeWidth={activeExchange === 'bybit' ? "4" : "3"}
                          className="transition-all duration-300"
                        />

                        {/* Bottom Stem */}
                        <path 
                          d="M400 356 L 400 400" 
                          stroke={activeExchange === 'bitget' || activeExchange === 'okx' ? "#B6F26F" : "white"} 
                          strokeOpacity={activeExchange === 'bitget' || activeExchange === 'okx' ? "1" : "0.3"} 
                          strokeWidth={activeExchange === 'bitget' || activeExchange === 'okx' ? "4" : "3"}
                          className="transition-all duration-300"
                        />
                        {/* Bottom Branches */}
                        <path 
                          d="M250 452 C 250 400, 380 400, 400 400" 
                          stroke={activeExchange === 'bitget' ? "#B6F26F" : "white"} 
                          strokeOpacity={activeExchange === 'bitget' ? "1" : "0.3"} 
                          strokeWidth={activeExchange === 'bitget' ? "4" : "3"}
                          className="transition-all duration-300"
                        />
                        <path 
                          d="M550 452 C 550 400, 420 400, 400 400" 
                          stroke={activeExchange === 'okx' ? "#B6F26F" : "white"} 
                          strokeOpacity={activeExchange === 'okx' ? "1" : "0.3"} 
                          strokeWidth={activeExchange === 'okx' ? "4" : "3"}
                          className="transition-all duration-300"
                        />
                     </svg>
                </div>

                {/* Center Node: Cuantum */}
                <div className={`absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-10 flex flex-col items-center transition-all duration-500 ${activeExchange ? 'scale-110' : ''}`}>
                     <div className={`relative w-28 h-28 bg-[#050505] rounded-full border flex items-center justify-center shadow-[0_0_30px_rgba(182,242,111,0.2)] z-20 transition-all duration-500 ${activeExchange ? 'border-[#B6F26F] shadow-[0_0_50px_rgba(182,242,111,0.4)]' : 'border-[#B6F26F]/50'}`}>
                        <img src="/images/logo-icon.png" alt="Cuantum" className="object-contain w-12 h-12" />
                     </div>
                     <div className={`mt-5 text-3xl font-bold tracking-widest uppercase drop-shadow-lg transition-colors duration-300 ${activeExchange ? 'text-[#B6F26F]' : 'text-white'}`}>Cuantum</div>
                </div>

                {/* Top Left: Binance */}
                <div 
                  className="absolute top-[16.67%] left-[31.25%] -translate-x-1/2 -translate-y-1/2 z-10 group cursor-pointer"
                  onMouseEnter={() => setActiveExchange('binance')}
                  onMouseLeave={() => setActiveExchange(null)}
                >
                    <div className={`w-24 h-24 rounded-full bg-white flex items-center justify-center transition-all duration-300 shadow-xl border border-white/5 group-hover:scale-125 group-hover:border-[#B6F26F] group-hover:shadow-[0_0_30px_rgba(182,242,111,0.6)] ${activeExchange === 'binance' ? 'scale-125 border-[#B6F26F] shadow-[0_0_30px_rgba(182,242,111,0.6)]' : ''}`}>
                        <img src="/images/logo-binance.png" alt="Binance" className="object-contain w-16 h-16" />
                    </div>
                </div>

                {/* Top Right: Bybit */}
                <div 
                  className="absolute top-[16.67%] left-[68.75%] -translate-x-1/2 -translate-y-1/2 z-10 group cursor-pointer"
                  onMouseEnter={() => setActiveExchange('bybit')}
                  onMouseLeave={() => setActiveExchange(null)}
                >
                    <div className={`w-24 h-24 rounded-full bg-white flex items-center justify-center transition-all duration-300 shadow-xl border border-white/5 group-hover:scale-125 group-hover:border-[#B6F26F] group-hover:shadow-[0_0_30px_rgba(182,242,111,0.6)] ${activeExchange === 'bybit' ? 'scale-125 border-[#B6F26F] shadow-[0_0_30px_rgba(182,242,111,0.6)]' : ''}`}>
                        <img src="/images/logo-bybit.png" alt="Bybit" className="object-contain w-14 h-14" />
                    </div>
                </div>

                {/* Bottom Left: Bitget */}
                <div 
                  className="absolute top-[83.33%] left-[31.25%] -translate-x-1/2 -translate-y-1/2 z-10 group cursor-pointer"
                  onMouseEnter={() => setActiveExchange('bitget')}
                  onMouseLeave={() => setActiveExchange(null)}
                >
                    <div className={`w-24 h-24 rounded-full bg-white flex items-center justify-center transition-all duration-300 shadow-xl border border-white/5 group-hover:scale-125 group-hover:border-[#B6F26F] group-hover:shadow-[0_0_30px_rgba(182,242,111,0.6)] ${activeExchange === 'bitget' ? 'scale-125 border-[#B6F26F] shadow-[0_0_30px_rgba(182,242,111,0.6)]' : ''}`}>
                        <img src="/images/logo-bitget.png" alt="Bitget" className="object-contain w-14 h-14" />
                    </div>
                </div>

                {/* Bottom Right: OKX */}
                <div 
                  className="absolute top-[83.33%] left-[68.75%] -translate-x-1/2 -translate-y-1/2 z-10 group cursor-pointer"
                  onMouseEnter={() => setActiveExchange('okx')}
                  onMouseLeave={() => setActiveExchange(null)}
                >
                     <div className={`w-24 h-24 rounded-full bg-white flex items-center justify-center transition-all duration-300 shadow-xl border border-white/5 group-hover:scale-125 group-hover:border-[#B6F26F] group-hover:shadow-[0_0_30px_rgba(182,242,111,0.6)] ${activeExchange === 'okx' ? 'scale-125 border-[#B6F26F] shadow-[0_0_30px_rgba(182,242,111,0.6)]' : ''}`}>
                        <img src="/images/logo-okx.png" alt="OKX" className="object-contain w-14 h-14" />
                    </div>
                </div>

            </div>
        </div>
      </section>

      {/* TESTIMONIALS */}
      <section className="bg-[#0b1210] py-24 text-white relative overflow-hidden">
        {/* Background Elements */}
        <div className="overflow-hidden absolute top-0 left-0 w-full h-full pointer-events-none">
            <div className="absolute top-[20%] left-[-10%] w-[400px] h-[400px] bg-[#B6F26F] opacity-[0.05] blur-[120px] rounded-full"></div>
            <div className="absolute bottom-[20%] right-[-10%] w-[300px] h-[300px] bg-[#0F493D] opacity-[0.1] blur-[100px] rounded-full"></div>
        </div>

        <div className="container relative z-10 px-4 mx-auto">
             <div className="mb-16 text-center">
                <div className="inline-block px-6 py-2 rounded-full border border-[#B6F26F]/30 bg-[#B6F26F]/5 backdrop-blur-sm text-[#B6F26F] text-sm font-bold tracking-wide mb-6 shadow-[0_0_15px_rgba(182,242,111,0.1)]">
TRUSTED BY PROFESSIONAL TRADERS
                </div>
                <h2 className="mb-4 text-4xl font-bold md:text-5xl">What Traders Say About Cuantum</h2>
                <p className="mx-auto max-w-2xl text-gray-400">Feedback from traders using Cuantum for systematic, rule-based execution.</p>
            </div>

            <div className="grid gap-8 mx-auto max-w-6xl md:grid-cols-3">
                {/* Card 1 */}
                <div className="bg-[#15211A]/60 backdrop-blur-xl border border-white/5 p-8 rounded-2xl hover:border-[#B6F26F]/50 transition duration-500 hover:shadow-[0_10px_40px_-10px_rgba(182,242,111,0.1)] group hover:-translate-y-2">
                    <div className="flex gap-1 text-[#B6F26F] mb-6 drop-shadow-[0_0_5px_rgba(182,242,111,0.5)]">★★★★★</div>
                    <p className="mb-8 text-lg italic leading-relaxed text-gray-200">“The strategy library is solid, but the real value is transparency.
 Every trade is fully auditable — no black boxes.”</p>
                    <div className="flex gap-4 items-center pt-6 mt-auto border-t border-white/5">
                        <div className="relative">
                            <div className="absolute inset-0 bg-[#B6F26F] opacity-20 blur-md rounded-full"></div>
                            <img src="/images/img-review-1.png" alt="Karen T." className="object-cover relative z-10 w-12 h-12 rounded-full border border-white/10" />
                        </div>
                        <div>
                            <div className="font-bold text-white group-hover:text-[#B6F26F] transition">Karen T.</div>
                            <div className="text-xs text-gray-400">Systematic Trader</div>
                        </div>
                    </div>
                </div>
                {/* Card 2 */}
                <div className="bg-[#15211A]/60 backdrop-blur-xl border border-white/5 p-8 rounded-2xl hover:border-[#B6F26F]/50 transition duration-500 hover:shadow-[0_10px_40px_-10px_rgba(182,242,111,0.1)] group hover:-translate-y-2">
                    <div className="flex gap-1 text-[#B6F26F] mb-6 drop-shadow-[0_0_5px_rgba(182,242,111,0.5)]">★★★★★</div>
                    <p className="mb-8 text-lg italic leading-relaxed text-gray-200">“The execution controls give me exactly what I need — leverage settings, take-profit rules, and real-time status.
No noise. Just reliable execution.”</p>
                    <div className="flex gap-4 items-center pt-6 mt-auto border-t border-white/5">
                         <div className="relative">
                            <div className="absolute inset-0 bg-[#B6F26F] opacity-20 blur-md rounded-full"></div>
                            <img src="/images/img-review-2.png" alt="Andrew T." className="object-cover relative z-10 w-12 h-12 rounded-full border border-white/10" />
                        </div>
                        <div>
                            <div className="font-bold text-white group-hover:text-[#B6F26F] transition">Andrew T.</div>
                            <div className="text-xs text-gray-400">Crypto Fund Manager</div>
                        </div>
                    </div>
                </div>
                {/* Card 3 */}
                <div className="bg-[#15211A]/60 backdrop-blur-xl border border-white/5 p-8 rounded-2xl hover:border-[#B6F26F]/50 transition duration-500 hover:shadow-[0_10px_40px_-10px_rgba(182,242,111,0.1)] group hover:-translate-y-2">
                    <div className="flex gap-1 text-[#B6F26F] mb-6 drop-shadow-[0_0_5px_rgba(182,242,111,0.5)]">★★★★★</div>
                    <p className="mb-8 text-lg italic leading-relaxed text-gray-200">“The subscription pricing is reasonable for the level of infrastructure and transparency provided.
It aligns well with long-term strategy deployment.”</p>
                    <div className="flex gap-4 items-center pt-6 mt-auto border-t border-white/5">
                        <div className="w-12 h-12 bg-[#1A2922] rounded-full flex items-center justify-center text-xs font-bold text-[#B6F26F] border border-[#B6F26F]/20 shadow-[0_0_10px_rgba(182,242,111,0.1)]">BW</div>
                        <div>
                            <div className="font-bold text-white group-hover:text-[#B6F26F] transition">Benjamin W.</div>
                            <div className="text-xs text-gray-400">Professional Crypto Trader</div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
      </section>

      {/* PARTNER WITH CUANTUM */}
      <section className="overflow-hidden relative px-4 py-20 bg-general">
        <div className="absolute inset-0 bg-grid-pattern opacity-[0.02] bg-repeat pointer-events-none"></div>
        <div className="container relative z-10 mx-auto max-w-5xl">
            <div className="bg-[#0D1412]/80 backdrop-blur-xl border border-white/10 rounded-3xl p-12 relative overflow-hidden group hover:border-[#B6F26F]/30 transition duration-500">
                {/* Glow Effects */}
                <div className="absolute top-[-20%] right-[-10%] w-[400px] h-[400px] bg-[#B6F26F] opacity-[0.08] blur-[100px] rounded-full pointer-events-none group-hover:opacity-[0.12] transition duration-500"></div>
                <div className="absolute bottom-[-20%] left-[-10%] w-[300px] h-[300px] bg-[#0F493D] opacity-[0.1] blur-[80px] rounded-full pointer-events-none"></div>
                
                <div className="flex relative z-10 flex-col gap-10 items-center md:flex-row">
                    <div className="flex-1">
                        <h2 className="mb-6 text-3xl font-bold leading-tight text-white md:text-4xl">Partner with <span className="text-transparent bg-clip-text bg-gradient-to-r from-[#B6F26F] to-white">Cuantum</span></h2>
                        <p className="mb-8 text-lg font-light leading-relaxed text-gray-300">
                            Refer serious traders. Earn on real performance. <br/>
If your audience consists of intermediate to professional traders, Cuantum is built for them.
Institutional-grade strategies, transparent execution, and performance-aligned incentives — without custody risk. <br/>     
                       <span className="font-medium text-white">Cuantum enables your audience to access curated quantitative strategies with full trade visibility, while you earn through a profit-aligned partner model.
</span>
                        </p>
                        <a href="/register" className="btn-primary inline-flex items-center gap-2 shadow-[0_0_20px_rgba(182,242,111,0.3)] hover:shadow-[0_0_30px_rgba(182,242,111,0.5)] transform hover:-translate-y-1 transition-all duration-300">
                            Become a Partner
                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M17 8l4 4m0 0l-4 4m4-4H3"></path></svg>
                        </a>
                    </div>
                    <div className="hidden md:block">
                        <div className="w-40 h-40 rounded-full bg-gradient-to-tr from-[#B6F26F]/20 to-transparent border border-[#B6F26F]/30 flex items-center justify-center backdrop-blur-sm animate-pulse shadow-[0_0_30px_rgba(182,242,111,0.1)]">
                             <img src="/images/logo-icon.png" alt="Cuantum" className="w-20 h-auto opacity-80" />
                        </div>
                    </div>
                </div>
            </div>
        </div>
      </section>

      {/* FAQ SECTION */}
      <section className="bg-[#0b1210] py-24 text-white relative">
         <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-[#15211A] to-[#0b1210] opacity-60"></div>
        <div className="container relative z-10 px-4 mx-auto max-w-4xl">
            <div className="mb-16 text-center">
                 <h2 className="mb-4 text-4xl font-bold">Frequently Asked Questions</h2>
                 <p className="text-gray-400">Everything you need to know about the Cuantum protocol.</p>
            </div>
            
            <div className="space-y-4">
                 <Accordion />
            </div>
        </div>
      </section>

    </>
  );
}

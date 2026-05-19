"use client";

import { useEffect, useRef, useState } from "react";
import Accordion from "../src/components/ui/Accordion";

/* ---------------- price flash hook ---------------- */
function usePriceFlash(price) {
  const prev = useRef();
  const [direction, setDirection] = useState(null);

  useEffect(() => {
    if (price === undefined || prev.current === undefined) {
      prev.current = price;
      return;
    }

    if (price > prev.current) setDirection("up");
    else if (price < prev.current) setDirection("down");

    prev.current = price;

    const timeout = setTimeout(() => setDirection(null), 600);
    return () => clearTimeout(timeout);
  }, [price]);

  return direction;
}

/* ---------------- page ---------------- */
export default function Page() {
  const [prices, setPrices] = useState({});

  useEffect(() => {
    const fetchPrices = async () => {
      try {
        const res = await fetch(
          "https://api.coingecko.com/api/v3/simple/price" +
            "?ids=bitcoin,ethereum,solana,binancecoin" +
            "&vs_currencies=usd" +
            "&include_24hr_change=true" +
            "&include_24hr_vol=true"
        );
        const data = await res.json();
        setPrices(data);
      } catch (e) {
        console.error("Failed to fetch prices", e);
      }
    };

    fetchPrices();
    const interval = setInterval(fetchPrices, 30000);
    return () => clearInterval(interval);
  }, []);

  const btcFlash = usePriceFlash(prices.bitcoin?.usd);
  const ethFlash = usePriceFlash(prices.ethereum?.usd);
  const solFlash = usePriceFlash(prices.solana?.usd);
  const bnbFlash = usePriceFlash(prices.binancecoin?.usd);

  const renderCard = (id, name, pair, icon, flash) => {
    const coin = prices[id];

    return (
      <div
        className={`bg-[#97BE7F]/50 p-6 rounded-3xl transition-colors ${
          flash === "up"
            ? "pulse-green"
            : flash === "down"
            ? "pulse-red"
            : ""
        }`}
      >
        <div className="flex items-center mb-6">
          <img src={icon} alt={name} className="w-auto h-14 me-auto" />
          <div
            className={`text-3xl font-bold transition-colors ${
              flash === "up"
                ? "text-green-600"
                : flash === "down"
                ? "text-red-600"
                : ""
            }`}
          >
            ${coin?.usd?.toLocaleString() ?? "-"}
          </div>
        </div>

        <div className="text-4xl font-bold">{name}</div>
        <p className="mb-6">{pair}</p>

        <div className="flex items-center">
          <p className="me-auto">24H Change:</p>
          <div
            className={`font-bold ${
              coin?.usd_24h_change >= 0
                ? "text-green-600"
                : "text-red-600"
            }`}
          >
            {coin ? `${coin.usd_24h_change.toFixed(2)}%` : "-"}
          </div>
        </div>

        <hr />

        <div className="flex items-center">
          <p className="me-auto">Volume</p>
          <div className="font-bold">
            {coin ? `$${coin.usd_24h_vol.toLocaleString()}` : "-"}
          </div>
        </div>
      </div>
    );
  };

  return (

    <>
      <section className="home-section">
        <div className="container mx-auto px-4 py-20 text-center text-white relative z-[2]">
          <h1 className="mb-4 text-5xl font-semibold leading-tight">
            Automate the Edge [Trader-Built] Strategies Deployed as Your Bot.
          </h1>
          <div className="w-full mx-auto mb-6 lg:w-1/2">
            <p className="mb-8">
CUANTUM is a personal algo-bot command center for intermediate and pro traders — 
powered by a strategy library built by traders. Connect your exchanges, 
choose a strategy, deploy your bot, and monitor every order in real time. 
            </p>
          </div>

        </div>
        <img
          src="/images/img-home.png"
          alt="Home"
          className="absolute bottom-0 object-cover w-full"
        />
      </section>

      {/* MARK:service-section */}
      <section className="service-section">
        <div className="container px-4 py-20 mx-auto">
          <div className="mb-8 badge">Services</div>
          <div className="mb-8">
            <h1 className="mb-4 text-5xl font-semibold leading-tight text-black">
              What Does<br></br>Cuantum Do?
            </h1>
            <p className="mb-8 text-balance">
              Here our features that we present to<br></br>make it easier for
              each of our users
            </p>
          </div>
          <div className="grid gap-4 lg:grid-cols-3">
            <div className="lg:col-span-2">
              <div className="grid gap-5 lg:grid-cols-2">
                <div className="col-span-2 lg:col-span-1">
                  <div className="bg-[#97BE7F] p-4 rounded-3xl shadow text-center lg:aspect-square content-center">
                    <h2 className="mb-2 text-lg font-semibold">
                      Trader-Built Strategies
                    </h2>
                    <p>
Pick from strategies created by real traders — built for real conditions, not marketing slides.

                    </p>
                  </div>
                </div>
                <div className="col-span-2 lg:col-span-1">
                  <div className="bg-[#B6F26F] p-4 rounded-3xl shadow text-center lg:aspect-square content-center">
                    <h2 className="mb-2 text-lg font-semibold">
Personal Bot Deployment                    </h2>
                    <p>
                      Turn that strategy into disciplined execution: rules run consistently, without emotion.

                    </p>
                  </div>
                </div>
                <div className="col-span-2">
                  <div className="bg-[url('/images/img-service-1.jpg')] bg-cover bg-center overflow-hidden shadow text-center aspect-[2/1] rounded-3xl">
                    <div className="grid h-full gap-5 lg:grid-cols-2">
                      <div className="content-center h-full p-4 text-center bg-white/50 backdrop-blur-md rounded-3xl">
                        <h2 className="mb-2 text-lg font-semibold">
                          Unified Exchange Management
                        </h2>
                        <p>
                         Connect and manage exchanges in one place — no tab-hopping.

                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
            <div className="col-span-1">
              <div className="bg-[url('/images/img-service-2.jpg')] bg-cover bg-center overflow-hidden shadow text-center rounded-3xl flex flex-col h-full">
                <div className="content-center p-4 mt-auto text-center bg-white/50 backdrop-blur-md lg:aspect-square rounded-3xl">
                  <h2 className="mb-2 text-lg font-semibold">
                    Monitoring + Trade Forensics
                  </h2>
                  <p>
 Every order is traceable: time, symbol, side, qty, price, status, tag, venue order ID.

                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* MARK:advantages section */}
      <section className="advantages-section">
        <div className="mb-8">
          <div className="container px-4 py-20 mx-auto">
            <h1 className="mb-10 text-4xl font-semibold leading-tight text-center text-black text-pretty lg:text-5xl lg:mb-20">
              The Advantages of Cuantum<br></br>  
            </h1>
            <div className="grid gap-4 lg:grid-cols-2 lg:gap-8">
              <div className="item-advantage">
                <h4 className="text-2xl font-bold">Strategy Edge (Built by Traders)</h4>
                <p>
Instead of “DIY everything,” you start with strategies designed by traders — then execute them with your own controls.

                </p>

              </div>
              <div className="item-advantage green">
                <h4 className="text-2xl font-bold">Pro-Grade Bot Control (My Bots)</h4>
                <p>
See the details that matter: strategy, exchange pair, leverage mode, TP rules, live status, actions.

                </p>

              </div>
              <div className="item-advantage green">
                <h4 className="text-2xl font-bold">Transparency (No Blind Spots)</h4>
                <p>
You can verify execution in Transactions — not just stare at PnL.

                </p>

              </div>
              <div className="item-advantage">
                <h4 className="text-2xl font-bold">Multi-Exchange Ops</h4>
                <p>
Operate across multiple venues from one dashboard.

                </p>

              </div>
            </div>
          </div>
        </div>
      </section>

      {/* MARK:Worldwide section */}
      <section className="worldwide-section">
        <div className="mb-8">
          <div className="container px-4 py-20 mx-auto">
            <div className="mb-10 text-center lg:mb-20">
              <h1 className="text-4xl font-semibold leading-tight text-center text-black text-pretty lg:text-5xl">
                Trusted Worldwide since 2025
              </h1>
              <p>For every market trend-bullish, flat, or bearish</p>
            </div>
            <div className="p-6 bg-gradient-green rounded-3xl">
              <div className="grid gap-4 lg:grid-cols-4">
                <div className="content-center text-center border border-white bg-white/50 rounded-3xl aspect-square">
                  <div className="font-bold text-[#0F493D] text-6xl">739+</div>
                  <p>Bot Created</p>
                </div>
                <div className="content-center text-center border border-white bg-white/50 rounded-3xl aspect-square">
                  <div className="font-bold text-[#0F493D] text-6xl">27K</div>
                  <p>Exchange Account</p>
                </div>
                <div className="content-center text-center border border-white bg-white/50 rounded-3xl aspect-square">
                  <div className="font-bold text-[#0F493D] text-6xl">43K</div>
                  <p>Trader Registered</p>
                </div>
                <div className="content-center text-center border border-white bg-white/50 rounded-3xl aspect-square">
                  <div className="font-bold text-[#0F493D] text-6xl">$32B</div>
                  <p>Volume Created</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* MARK:Benefit section */}
      <section className="worldwide-section">
        <div className="mb-8">
          <div className="container px-4 py-20 mx-auto">
            <div className="mb-10 text-center lg:mb-20">
              <h1 className="text-4xl font-semibold leading-tight text-center text-black text-pretty lg:text-5xl">
                How Cuantum Benefits You
              </h1>
            </div>
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="col-span-1">
                <img
                  src="/images/img-benefit.png"
                  alt="Benefit"
                  className="w-full"
                />
              </div>
              <div className="col-span-1">
                <div className="flex flex-col mb-8 lg:mb-20">
                  <div className="flex flex-wrap gap-2 mb-4">
                    <div className="badge">Multi Strategies</div>
                    <div className="badge">Trailing Stop</div>
                    <div className="badge">Reinvesting Trading</div>
                  </div>
                  <div className="mb-6 text-2xl font-semibold">
                    Customise Ready-Made Strategies
                  </div>
                  <div className="mb-4 text-base">
                    Unleash the full potential of Cuantum's battle-tested
                    trading strategies with our powerful customization tools.
                    Tailor pre-built algos to match your unique trading style,
                    risk appetite, and market objectives. Whether you're a
                    seasoned pro or just starting out, our user-friendly
                    interface empowers you to take control and craft a trading
                    experience that aligns perfectly with your goals.
                  </div>
                  <a href="" className="btn-primary w-fit">
                    Try Signal Now
                  </a>
                </div>
                <div className="flex flex-col mb-8">
                  <div className="flex flex-wrap gap-2 mb-4">
                    <div className="badge">Reverse Trading</div>
                    <div className="badge">Cool Down Period</div>
                    <div className="badge">WebHook</div>
                  </div>
                  <div className="mb-6 text-2xl font-semibold">
                    Execute External Signals
                  </div>
                  <div className="mb-4 text-base">
                    Expand your trading horizons with Cuantum's External
                    Signal execution capabilities. Seamlessly integrate
                    third-party signal providers, trusted analysts, or your own
                    proprietary strategies into our platform. With just a few
                    clicks, you can effortlessly deploy and execute trades based
                    on these external signals, opening up a world of new
                    profit-generating opportunities.
                  </div>
                  <a href="" className="btn-primary w-fit">
                    Try SIgnal Bot
                  </a>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* MARKET SECTION */}
      <section className="worldwide-section">
        <div className="container px-4 py-20 mx-auto">
          <div className="mb-10 text-center lg:mb-20">
            <h1 className="text-4xl font-semibold lg:text-5xl">
              Trusted Worldwide since 2025
            </h1>
            <p>For every market trend — bullish, flat, or bearish</p>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-4 lg:mb-20">
            {renderCard(
              "bitcoin",
              "Bitcoin",
              "BTC/USD",
              "/images/icon-bitcoin.png",
              btcFlash
            )}
            {renderCard(
              "ethereum",
              "Ethereum",
              "ETH/USD",
              "/images/icon-eth.png",
              ethFlash
            )}
            {renderCard(
              "solana",
              "Solana",
              "SOL/USD",
              "/images/icon-solana.png",
              solFlash
            )}
            {renderCard(
              "binancecoin",
              "BNB",
              "BNB/USD",
              "/images/icon-bnb.png",
              bnbFlash
            )}
          </div>
        </div>
      </section>

      {/* MARK:Exc section */}
      <section className="exchange-section">
        <div className="mb-8">
          <div className="container px-4 py-20 mx-auto">
            <div className="mb-10 text-center lg:mb-20">
              <h1 className="text-4xl font-semibold leading-tight text-center text-black text-pretty lg:text-5xl">
MANAGE ALL YOUR EXCHANGES
              </h1>
              <p>
Connect once, manage everything in one place — bots, transactions, balances.

              </p>
            </div>
            <div className="flex flex-wrap justify-center w-full gap-5 mx-auto mb-10 lg:w-3/5 lg:mb-20">
              <img
                src="/images/logo-binance.png"
                alt="Binance"
                className="w-auto h-14"
              />
              <img
                src="/images/logo-bybit.png"
                alt="Bybit"
                className="w-auto h-14"
              />
              <img
                src="/images/logo-bitget.png"
                alt="BitGet"
                className="w-auto h-14"
              />
              <img
                src="/images/logo-okx.png"
                alt="OKX"
                className="w-auto h-14"
              />
            </div>

          </div>
        </div>
      </section>

      {/* MARK:Text section */}
      <section className="bg-[#97BE7F]/20 py-14">
        <div className="container px-4 mx-auto">
          <div className="flex flex-col">
            <div className="mb-8 text-5xl font-bold leading-tight">
ABOUT CUANTUM            </div>
            <p>
Most platforms either sell subscriptions (you pay even when you lose) or hide the real mechanics behind a glossy UI. CUANTUM is built for traders who want two things: real strategy edge and clean execution visibility.
That’s why CUANTUM combines a trader-built strategy library with a personal bot engine you run on your own exchange accounts — plus a full audit trail through your dashboard: Strategies → My Bots → Transactions → Balances.
And the model stays aligned: profit-sharing only when you profit.

            </p>

          </div>
        </div>
      </section>

      {/* MARK:Review section */}
      <section className="exchange-section">
        <div className="mb-8">
          <div className="container px-4 py-20 mx-auto">
            <div className="mb-10 text-center lg:mb-20">
              <div className="mb-8 badge">Services</div>
              <h1 className="text-4xl font-semibold leading-tight text-center text-black text-pretty lg:text-5xl">
                Why do traders choose Cuantum
              </h1>
            </div>

            <div className="grid gap-4 lg:grid-cols-2 lg:gap-8">
              <div className="bg-[#97BE7F]/40 p-4 lg:p-8 rounded-3xl">
                <img
                  src="/images/image-5-star.png"
                  alt="star"
                  className="w-auto h-10 mb-4"
                />
                <p className="mb-6">
                  As someone new to algorithmic trading, Cuantum's ready-made
                  strategies were a lifesaver. I was able to hit the ground
                  running and start profiting right away, while still having the
                  flexibility to tweak the algos to my preferences.
                </p>
                <div className="flex items-center gap-4">
                  <img
                    src="/images/img-review-1.png"
                    alt="User 1"
                    className="h-16 shrink-0"
                  />
                  <div className="block">
                    <div className="text-xl font-bold">Sarah T.</div>
                    <p>Novice Trader</p>
                  </div>
                </div>
              </div>
              <div className="bg-[#97BE7F]/40 p-4 lg:p-8 rounded-3xl">
                <img
                  src="/images/image-5-star.png"
                  alt="star"
                  className="w-auto h-10 mb-4"
                />
                <p className="mb-6">
                  Executing trades based on external signals is so seamless with
                  Cuantum. I've integrated my proprietary signal system, and
                  the platform executes my trades flawlessly every time. It's
                  made a huge difference in my bottom line.
                </p>
                <div className="flex items-center gap-4">
                  <img
                    src="/images/img-review-2.png"
                    alt="User 2"
                    className="h-16 shrink-0"
                  />
                  <div className="block">
                    <div className="text-xl font-bold">Andrew T.</div>
                    <p>Professional Crypto Fund Manager</p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* MARK:Feature section */}
      <section className="py-20 bg-gradient-green">
        <div className="container px-4 mx-auto">
          <div className="mb-8 text-5xl font-bold leading-tight text-center">
            BENEFITS
          </div>
          <div className="flex flex-wrap items-stretch justify-center h-full gap-4 mb-10">
            <div className="bg-white/40 p-6 text-center rounded-2xl border border-white flex flex-col justify-baseline w-full sm:basis-[30%]">
              <img
                src="/images/img-feature-1.png"
                alt=""
                className="w-20 h-auto mx-auto mb-4"
              />
              <div className="mb-3 text-2xl font-bold">Edge without overbuilding</div>
              <p>
pick a trader-built strategy and deploy fast.

              </p>
            </div>
            <div className="bg-white/40 p-6 text-center rounded-2xl border border-white flex flex-col justify-baseline w-full sm:basis-[30%]">
              <img
                src="/images/img-feature-2.png"
                alt=""
                className="w-20 h-auto mx-auto mb-4"
              />
              <div className="mb-3 text-2xl font-bold">
Cleaner execution              </div>
              <p>
rules {">"} emotions.
              </p>
            </div>
            <div className="bg-white/40 p-6 text-center rounded-2xl border border-white flex flex-col justify-baseline w-full sm:basis-[30%]">
              <img
                src="/images/img-feature-3.png"
                alt=""
                className="w-20 h-auto mx-auto mb-4"
              />
              <div className="mb-3 text-2xl font-bold">Audit-grade review</div>
              <p>
full transaction logs to validate fills and behavior.

              </p>
            </div>
            <div className="bg-white/40 p-6 text-center rounded-2xl border border-white flex flex-col justify-baseline w-full sm:basis-[30%]">
              <img
                src="/images/img-feature-4.png"
                alt=""
                className="w-20 h-auto mx-auto mb-4"
              />
              <div className="mb-3 text-2xl font-bold">Operational clarity</div>
              <p>
exchanges, bots, balances — one command center.
              </p>
            </div>
            <div className="bg-white/40 p-6 text-center rounded-2xl border border-white flex flex-col justify-baseline w-full sm:basis-[30%]">
              <img
                src="/images/img-feature-5.png"
                alt=""
                className="w-20 h-auto mx-auto mb-4"
              />
              <div className="mb-3 text-2xl font-bold">Aligned monetization:</div>
              <p>
profit-sharing model.
              </p>
            </div>
          </div>
          <div className="flex justify-center">
            <a href="" className="btn-primary w-fit">
              Start Trial
            </a>
          </div>
        </div>
      </section>

      {/* MARK:FAQ section */}
      <section className="py-20 faq-section lg:py-32">
        <div className="container px-4 mx-auto">
          <div className="mb-20 lg:mb-32">
            <h1 className="mb-4 text-5xl font-semibold leading-tight text-black">
              Partner with CUANTUM — 
<br></br>
Refer Serious Traders, Earn on Performance.            </h1>
            <p className="w-full mb-8 text-balance lg:w-3/4">
If your audience is intermediate/pro traders, CUANTUM is an easy fit: trader-built strategies + transparent execution + profit-sharing alignment.

            </p>
          </div>
          <div className="grid gap-4 lg:grid-cols-3">
            <div className="text-5xl font-bold">FAQ</div>
            <div className="lg:col-span-2">
              <Accordion />
            </div>
          </div>
        </div>
      </section>
    </>
  );
}

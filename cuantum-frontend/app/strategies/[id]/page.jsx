"use client";

import { useEffect, useState } from "react";
import { apiGet } from "../../lib/api";
import Link from "next/link";
import { Lock } from "lucide-react";
import { FullPageLoader } from "../../../src/components/ui/Loader";
import LatestSignalsTable from "./_components/LatestSignalsTable";

export default function StrategyDetailPage({ params }) {
  const { id } = params;
  const [user, setUser] = useState(null);
  const [loadingUser, setLoadingUser] = useState(true);
  const [strategy, setStrategy] = useState(null);
  const [loadingData, setLoadingData] = useState(false);

  useEffect(() => {
    apiGet("/api/me")
      .then((res) => {
        if (res.ok) setUser(res.user);
      })
      .catch((e) => console.error("Failed to load user", e))
      .finally(() => setLoadingUser(false));
  }, []);

  useEffect(() => {
    if (
      user &&
      (user.subscriptionPlan === "basic" || user.subscriptionPlan === "pro")
    ) {
      setLoadingData(true);
      apiGet(`/api/strategies/${id}`)
        .then((s) => setStrategy(s))
        .catch(() => setStrategy(null))
        .finally(() => setLoadingData(false));
    }
  }, [user, id]);

  if (loadingUser) {
    return (
      <div className="bg-general min-h-content flex items-center justify-center">
        <FullPageLoader text="Checking subscription..." />
      </div>
    );
  }

  const isSubscribed =
    user &&
    (user.subscriptionPlan === "basic" || user.subscriptionPlan === "pro");

  if (!isSubscribed) {
    return (
      <div className="bg-general min-h-content flex flex-col items-center justify-center p-4 text-center">
        <div className="max-w-md w-full bg-[#15211A] border border-[#1f2b26] rounded-2xl p-8 flex flex-col items-center gap-6">
          <div className="w-16 h-16 rounded-full bg-red-500/10 flex items-center justify-center text-red-400">
            <Lock size={32} />
          </div>
          
          <div>
            <h1 className="text-2xl font-bold text-white mb-2">Access Restricted</h1>
            <p className="text-gray-400">
              Strategy details are exclusive to subscribed members.
              Please upgrade your plan to access premium strategies and automation.
            </p>
          </div>

          <Link
            href="/dashboard/pricing"
            className="w-full py-3 rounded-full bg-gradient-to-r from-[#B6F26F] to-[#D5F26F] text-black font-bold text-lg hover:opacity-90 transition text-center"
          >
            View Pricing Plans
          </Link>
          
          <div className="text-sm text-gray-500">
            Already have a plan? <Link href="/login" className="text-[#B6F26F] hover:underline">Log in</Link>
          </div>
        </div>
      </div>
    );
  }

  if (loadingData) {
    return (
      <main style={{ maxWidth: 800, margin: "40px auto", padding: "0 16px" }}>
        <FullPageLoader text="Loading strategy..." />
      </main>
    );
  }

  if (!strategy) {
    return (
      <main style={{ maxWidth: 800, margin: "40px auto", padding: "0 16px" }}>
        <h1 className="text-2xl font-bold text-white">Strategy not found</h1>
        <p className="text-gray-400 mt-2">
          Check the URL or go back to{" "}
          <Link href="/strategies" className="text-[#B6F26F] hover:underline">
            Strategies
          </Link>
          .
        </p>
      </main>
    );
  }

  return (
    <main style={{ maxWidth: 800, margin: "40px auto", padding: "0 16px" }} className="text-white">
      <Link href="/strategies" className="text-sm opacity-70 hover:opacity-100">
        &larr; Back
      </Link>
      <h1 className="text-3xl font-bold mt-2 mb-2">{strategy.name}</h1>
      <div className="text-sm opacity-70 mb-4">
        {strategy.marketType || "—"} · {strategy.timeframe || "—"}
      </div>
      <p className="text-base leading-relaxed opacity-90">{strategy.description || "—"}</p>

      {Array.isArray(strategy.params) && strategy.params.length > 0 && (
        <div className="mt-6 p-4 border border-[#1f2b26] rounded-xl bg-[#15211A]">
          <h3 className="text-lg font-bold mb-3">Parameters</h3>
          <div className="grid grid-cols-2 gap-3 text-sm">
            {strategy.params.map((p) => (
              <div key={p.label} className="flex flex-col p-3 bg-black/20 rounded-xl">
                <span className="text-xs opacity-70">{p.label}</span>
                <span className="font-mono font-medium text-white">{p.value}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="mt-6 p-4 border border-[#1f2b26] rounded-xl bg-[#15211A]">
        <h3 className="text-lg font-bold mb-2">Strategy status</h3>
        {/* Placeholder for status if component missing */}
        <div className="text-sm text-gray-400">Active</div>
      </div>

      <LatestSignalsTable
        strategyId={id}
        symbol={strategy.symbol || strategy?.config?.symbol || null}
      />

      <div className="mt-6">
        <Link
          href={`/bots/new?strategyId=${id}`}
          className="inline-block px-6 py-3 rounded-xl bg-[#B6F26F] text-black font-bold hover:opacity-90"
        >
          Copy this strategy
        </Link>
      </div>
    </main>
  );
}

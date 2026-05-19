"use client";

import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import BotForm from "../_components/BotForm";

function NewBotContent() {
  const searchParams = useSearchParams();
  const strategyId = searchParams.get("strategyId") || "";
  return <BotForm initialStrategyId={strategyId} />;
}

export default function NewBotPage() {
  return (
    <Suspense fallback={<div className="text-white p-10 text-center">Loading...</div>}>
      <NewBotContent />
    </Suspense>
  );
}

"use client";

import Link from "next/link";
import { useEffect } from "react";
import { RefreshCcw } from "lucide-react";

export default function Error({ error, reset }) {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") {
      console.error(error);
    }
  }, [error]);

  return (
    <div className="min-h-content flex items-center justify-center px-6">
      <div className="w-full max-w-md rounded-3xl border border-[#1f2b26] bg-[#0b1210] p-8 text-center">
        <div className="text-2xl font-bold text-white">Something went wrong</div>
        <p className="mt-2 text-sm text-gray-400">
          Please refresh or try again. If it keeps happening, contact support.
        </p>
        <div className="mt-6 flex flex-col gap-3">
          <button
            onClick={() => reset()}
            className="inline-flex items-center justify-center gap-2 rounded-full bg-gradient-to-r from-[#B6F26F] to-[#D5F26F] px-5 py-2 text-sm font-semibold text-black transition hover:opacity-90"
          >
            <RefreshCcw className="h-4 w-4" />
            Try again
          </button>
          <Link
            href="/"
            className="text-sm text-gray-300 underline hover:text-white"
          >
            Go back home
          </Link>
        </div>
      </div>
    </div>
  );
}

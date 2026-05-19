"use client";

import Link from "next/link";

export default function NotFound() {
  return (
    <div className="min-h-content flex items-center justify-center px-6">
      <div className="w-full max-w-md rounded-3xl border border-[#1f2b26] bg-[#0b1210] p-8 text-center">
        <div className="text-2xl font-bold text-white">Page not found</div>
        <p className="mt-2 text-sm text-gray-400">
          The page you’re looking for doesn’t exist or was moved.
        </p>
        <div className="mt-6">
          <Link
            href="/"
            className="inline-flex items-center justify-center rounded-full bg-gradient-to-r from-[#B6F26F] to-[#D5F26F] px-5 py-2 text-sm font-semibold text-black transition hover:opacity-90"
          >
            Go back home
          </Link>
        </div>
      </div>
    </div>
  );
}

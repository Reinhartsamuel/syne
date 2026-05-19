"use client";

import { useState, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { apiPost } from "../lib/api";

function ResetPasswordForm() {
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const router = useRouter();
  const searchParams = useSearchParams();
  const token = searchParams.get('token');

  async function onSubmit(e) {
    e.preventDefault();
    setErr("");
    setMsg("");
    
    if (password !== confirmPassword) {
      setErr("Passwords do not match");
      return;
    }

    if (!token) {
      setErr("Invalid or missing token");
      return;
    }

    setLoading(true);
    try {
      const res = await apiPost("/api/auth/reset-password", { token, password });
      setMsg(res.message);
      setTimeout(() => {
        router.push("/login");
      }, 3000);
    } catch (e) {
      setErr(e.message || "Failed to reset password");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="bg-exchange min-h-content flex flex-col justify-center text-white">
      <div className="container mx-auto px-4">
        <form onSubmit={onSubmit}>
          <div className="bg-[#0b1210] border border-gray-800 flex flex-col gap-4 rounded-3xl w-full max-w-[400px] mx-auto py-12 px-8 shadow-2xl relative">
            <img
              src="/images/logo-icon.png"
              alt="Logo Icon"
              className="w-20 h-auto mx-auto mb-2"
            />
            <div className="text-center font-bold text-3xl mb-1">Reset Password</div>
            <p className="text-center text-gray-400 text-sm mb-4">
              Enter your new password below.
            </p>

            <div className="flex flex-col gap-2">
              <label className="text-sm font-semibold">New Password<span className="text-red-500">*</span></label>
              <input
                type="password"
                required
                className="w-full bg-transparent border border-gray-700 text-white rounded-xl p-3 focus:outline-none focus:border-[#B6F26F] transition-colors"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>

            <div className="flex flex-col gap-2">
              <label className="text-sm font-semibold">Confirm Password<span className="text-red-500">*</span></label>
              <input
                type="password"
                required
                className="w-full bg-transparent border border-gray-700 text-white rounded-xl p-3 focus:outline-none focus:border-[#B6F26F] transition-colors"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
              />
            </div>

            {msg && <div className="text-green-400 text-center text-sm">{msg}</div>}
            {err && <div className="text-red-400 text-center text-sm">{err}</div>}
            
            <button 
              disabled={loading} 
              className="mt-4 w-full py-3 rounded-full bg-gradient-to-r from-[#B6F26F] to-[#D5F26F] text-black font-bold text-lg hover:opacity-90 transition disabled:opacity-50"
            >
              {loading ? "Resetting..." : "Reset Password"} 
            </button>
            
             <div className="text-center mt-4">
              <a href="/login" className="text-gray-400 hover:text-white text-sm underline">
                Back to Login
              </a>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<div className="text-white text-center p-10">Loading...</div>}>
      <ResetPasswordForm />
    </Suspense>
  );
}

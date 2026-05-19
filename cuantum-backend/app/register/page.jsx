"use client";

import { useState, useEffect, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { apiPost } from "../lib/api";

function RegisterForm() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [username, setUsername] = useState("");
  const [referralCode, setReferralCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const router = useRouter();
  const searchParams = useSearchParams();

  useEffect(() => {
    const ref = searchParams.get("ref");
    if (ref) {
      setReferralCode(ref);
    }
  }, [searchParams]);

  async function onSubmit(e) {
    e.preventDefault();
    setErr("");
    setLoading(true);
    try {
      const res = await apiPost("/api/auth/register", {
        email,
        password,
        username,
        referralCode
      });
      if (res?.token) {
        localStorage.setItem("token", res.token);
        router.push("/dashboard/profile"); // 👈 redirect after register
      }
    } catch (e) {
      setErr(e.message || "Register failed");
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
            <div className="text-center font-bold text-3xl mb-1">Sign Up</div>
            <p className="text-center text-gray-400 text-sm mb-4">
              Already have account?{" "}
              <a href="/login" className="text-gray-300 underline hover:text-white">
                Sign In
              </a>
            </p>

            <div className="flex flex-col gap-2">
              <label className="text-sm font-semibold">Email address<span className="text-red-500">*</span></label>
              <input
                type="email"
                required
                className="w-full bg-transparent border border-gray-700 text-white rounded-xl p-3 focus:outline-none focus:border-[#B6F26F] transition-colors"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>

            <div className="flex flex-col gap-2">
              <label className="text-sm font-semibold">Password<span className="text-red-500">*</span></label>
              <input
                type="password"
                required
                className="w-full bg-transparent border border-gray-700 text-white rounded-xl p-3 focus:outline-none focus:border-[#B6F26F] transition-colors"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>

            <div className="flex flex-col gap-2">
              <label className="text-sm font-semibold">Username<span className="text-red-500">*</span></label>
              <input
                type="text"
                required
                className="w-full bg-transparent border border-gray-700 text-white rounded-xl p-3 focus:outline-none focus:border-[#B6F26F] transition-colors"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
              />
            </div>

            <div className="flex flex-col gap-2">
              <label className="text-sm font-semibold">Referral Code (Optional)</label>
              <input
                type="text"
                className="w-full bg-transparent border border-gray-700 text-white rounded-xl p-3 focus:outline-none focus:border-[#B6F26F] transition-colors"
                value={referralCode}
                onChange={(e) => setReferralCode(e.target.value)}
                placeholder="Enter code if you have one"
              />
            </div>

            {err && <div className="text-red-400 text-center text-sm">{err}</div>}
            
            <button 
              disabled={loading} 
              className="mt-4 w-full py-3 rounded-full bg-gradient-to-r from-[#B6F26F] to-[#D5F26F] text-black font-bold text-lg hover:opacity-90 transition disabled:opacity-50"
            >
              {loading ? "Registering..." : "Register"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function RegisterPage() {
  return (
    <Suspense fallback={<div className="flex justify-center items-center min-h-screen text-white">Loading...</div>}>
      <RegisterForm />
    </Suspense>
  );
}

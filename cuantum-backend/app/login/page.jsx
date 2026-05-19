"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { apiPost } from "../lib/api";
import { useAuth } from "../context/AuthContext";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const router = useRouter();
  const { login } = useAuth();

  async function onSubmit(e) {
    e.preventDefault();
    setErr("");
    setLoading(true);
    try {
      const res = await apiPost("/api/auth/login", { email, password });
      if (res?.token) {
        login(res.token, email);
        router.push("/dashboard/profile"); // 👈 redirect after login
      }
    } catch (e) {
      setErr(e.message || "Login failed");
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
            <div className="text-center font-bold text-3xl mb-1">Sign In</div>
            <p className="text-center text-gray-400 text-sm mb-4">
              Don’t have account?{" "}
              <a href="/register" className="text-gray-300 underline hover:text-white">
                Sign Up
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

            <div className="flex justify-end">
              <a href="/forgot-password" className="text-sm text-gray-400 hover:text-white underline">
                Forgot Password?
              </a>
            </div>

            {err && <div className="text-red-400 text-center text-sm">{err}</div>}
            
            <button 
              disabled={loading} 
              className="mt-4 w-full py-3 rounded-full bg-gradient-to-r from-[#B6F26F] to-[#D5F26F] text-black font-bold text-lg hover:opacity-90 transition disabled:opacity-50"
            >
              {loading ? "Logging in..." : "Login"} 
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

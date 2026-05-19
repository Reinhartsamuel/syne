"use client";

import { useEffect, useState } from "react";
import { apiGet, apiPost } from "../../lib/api";
import { Check, X, Zap, AlertCircle, TrendingUp } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FullPageLoader } from "../../../src/components/ui/Loader";

const FEATURES_MATRIX = [
  { name: "Strategy Access", basic: "1", pro: "3" },
  { name: "Running Bots", basic: "3", pro: "10" },
  { name: "Profit Sharing Fee", basic: "20%", pro: "15%" },
  { name: "Future Trading", basic: true, pro: true },
  { name: "Cool Down between Deal", basic: true, pro: true },
  { name: "Open X deal & stop", basic: true, pro: true },
  { name: "Move Stop Loss to Breakeven", basic: true, pro: true },
  { name: "Wallet Percentage Trade", basic: true, pro: true },
];

const PLANS_INFO = {
  basic: { name: "Basic", price: 19, id: "basic" },
  pro: { name: "Pro", price: 29, id: "pro" }
};

export default function PricingPage() {
  const [plans, setPlans] = useState([]);
  const [fees, setFees] = useState({ basic: 25, pro: 15 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [subscribing, setSubscribing] = useState(false);
  const [subscription, setSubscription] = useState(null);
  const [billingCycle, setBillingCycle] = useState("monthly"); // 'monthly' | 'yearly'
  const router = useRouter();

  useEffect(() => {
    fetchData();
  }, []);

  const fetchData = async () => {
    try {
      // Fetch pricing (public)
      const pricingRes = await apiGet("/api/dashboard/pricing");
      if (pricingRes.ok) {
        if (Array.isArray(pricingRes.data)) {
          setPlans(pricingRes.data);
        } else {
          setPlans(pricingRes.data.plans);
          if (pricingRes.data.fees) setFees(pricingRes.data.fees);
        }
      } else {
        // Fallback or just ignore if we are using hardcoded matrix for UI
        console.warn("Using hardcoded plans for UI");
      }

      // Try fetching profile (protected) to check subscription
      try {
        const profileRes = await apiGet("/api/dashboard/profile");
        if (profileRes.ok && profileRes.data?.subscription) {
          setSubscription(profileRes.data.subscription);
        }
      } catch (e) {
        console.log("Not logged in or failed to fetch profile", e);
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  const handleSubscribe = async (planKey) => {
    // In a real app, you'd map the 'planKey' (basic, advance...) to the actual DB ID from 'plans' state
    // For now, we'll try to find a matching plan in the fetched 'plans' or use a hardcoded ID logic
    const planId = PLANS_INFO[planKey]?.id || planKey;
    
    // Check if user is logged in (subscription check)
    // If we want to strictly use the API plans:
    const apiPlan = plans.find(p => p.name.toLowerCase().includes(planKey) || p.price === PLANS_INFO[planKey].price);
    const finalPlanId = apiPlan ? apiPlan.id : planId;

    if (confirm(`Subscribe to ${PLANS_INFO[planKey].name} (${billingCycle})?`)) {
      setSubscribing(true);
      try {
        await apiPost("/api/dashboard/subscribe", { 
            planId: finalPlanId,
            cycle: billingCycle 
        });
        alert("Subscription successful!");
        router.refresh();
        fetchData(); // reload
      } catch (e) {
        alert(e.message || "Subscription failed. Please ensure you are logged in.");
      } finally {
        setSubscribing(false);
      }
    }
  };

  const getPrice = (basePrice) => {
    if (basePrice === 0) return "FREE";
    if (billingCycle === "yearly") {
      // 20% discount
      const discounted = basePrice * 0.8;
      return `$${discounted.toFixed(2)}`;
    }
    return `$${basePrice.toFixed(2)}`;
  };

  const getBillingLabel = () => {
    return billingCycle === "yearly" ? "/month (billed yearly)" : "/month";
  };

  const renderCell = (value) => {
    if (value === true) return <Check className="w-5 h-5 text-white mx-auto" />;
    if (value === false) return <X className="w-5 h-5 text-gray-600 mx-auto" />;
    return <span className="text-white font-medium">{value}</span>;
  };

  const getPlanStatus = (planKey) => {
    if (!subscription) return { isCurrent: false, label: "Subscribe" };
    
    // Attempt to match plan
    const apiPlan = plans.find(p => p.name.toLowerCase().includes(planKey));
    const planId = apiPlan ? apiPlan.id : PLANS_INFO[planKey]?.id;
    
    const isCurrent = subscription.plan === planId && subscription.status === 'active';
    return { 
        isCurrent, 
        label: isCurrent ? "Current Plan" : "Subscribe" 
    };
  };

  function MobilePricingCard({ planKey }) {
    const info = PLANS_INFO[planKey];
    const features = FEATURES_MATRIX;
    const isPro = planKey === 'pro';
    
    return (
      <div className={`rounded-3xl p-6 border ${isPro ? 'bg-[#15211A] border-[#B6F26F]/30' : 'bg-[#0b1210] border-white/10'} relative overflow-hidden`}>
        {isPro && (
           <div className="absolute top-0 right-0 bg-[#FFA500] text-black text-xs font-bold px-3 py-1 rounded-bl-xl uppercase tracking-wider">
             Best Value
           </div>
        )}
        
        <div className="text-center mb-6">
          <h3 className="text-2xl font-bold text-white mb-2">{info.name}</h3>
          <div className="text-4xl font-bold text-white mb-1">
            {getPrice(info.price)}
          </div>
          <div className="text-sm text-[#B6F26F] font-bold">
            {getBillingLabel()}
          </div>
        </div>

        <div className="mb-8">
           {renderButton(planKey, isPro ? 'filled' : 'outline')}
        </div>

        <div className="space-y-4">
          {features.map((feat, idx) => (
            <div key={idx} className="flex items-start justify-between border-b border-white/5 pb-2 last:border-0">
               <span className="text-gray-300 text-sm font-medium pr-4 text-left">{feat.name}</span>
               <div className="shrink-0">
                 {renderCell(feat[planKey])}
               </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  const renderButton = (planKey, variant = "outline") => {
    const { isCurrent, label } = getPlanStatus(planKey);
    const isBasic = planKey === 'basic';
    
    // If basic and not logged in (subscription null), show "Sign Up"
    // If basic and logged in and isCurrent, show "Current Plan"
    // If basic and logged in and NOT current, show "Downgrade" or "Select"
    
    let buttonLabel = label;
    if (isBasic && !subscription) buttonLabel = "Sign Up";
    
    const baseClasses = "px-8 py-3 rounded-full font-bold transition w-full disabled:opacity-50 disabled:cursor-not-allowed";
    const variants = {
        filled: "bg-[#B6F26F] text-black hover:opacity-90 shadow-[0_0_20px_rgba(182,242,111,0.3)]",
        outline: "bg-transparent border border-white/20 hover:border-[#B6F26F] text-white hover:text-[#B6F26F]",
        current: "bg-[#1A2922] text-[#B6F26F] border border-[#B6F26F]/50 cursor-default"
    };

    const variantClass = isCurrent ? variants.current : variants[variant];

    return (
        <button 
            onClick={() => !isCurrent && handleSubscribe(planKey)}
            disabled={subscribing || isCurrent}
            className={`${baseClasses} ${variantClass}`}
        >
            {subscribing && !isCurrent ? "Processing..." : buttonLabel}
        </button>
    );
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-exchange text-white">
        <FullPageLoader text="Loading Pricing..." />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-exchange text-white p-4 md:p-8 font-sans">
      <div className="max-w-6xl mx-auto text-center space-y-12">
        
        {/* Header */}
        <div className="space-y-6 relative">
             {/* Background Glow */}
             <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[500px] h-[200px] bg-[#B6F26F] opacity-[0.15] blur-[100px] rounded-full pointer-events-none"></div>
             
          <h1 className="text-6xl md:text-8xl font-bold text-white tracking-tighter">
            Pricing
          </h1>
          
          {/* Toggle */}
          <div className="flex justify-center items-center gap-4 mt-8 relative z-10">
            <span className={`text-lg font-medium transition ${billingCycle === 'monthly' ? 'text-white' : 'text-gray-500'}`}>Monthly</span>
            <button 
                onClick={() => setBillingCycle(prev => prev === 'monthly' ? 'yearly' : 'monthly')}
                className="w-16 h-8 bg-[#1A2922] border border-[#B6F26F]/30 rounded-full relative p-1 transition-all hover:border-[#B6F26F]"
            >
                <div className={`w-6 h-6 bg-[#B6F26F] rounded-full shadow-lg transition-all transform ${billingCycle === 'yearly' ? 'translate-x-8' : 'translate-x-0'}`}></div>
            </button>
            <span className={`text-lg font-medium transition flex items-center gap-2 ${billingCycle === 'yearly' ? 'text-white' : 'text-gray-500'}`}>
                Yearly 
                <span className="text-xs bg-[#B6F26F] text-black px-2 py-0.5 rounded-full font-bold">-20%</span>
            </span>
          </div>
        </div>

        {/* Mobile Pricing Cards */}
        <div className="md:hidden space-y-6">
           <MobilePricingCard planKey="basic" />
           <MobilePricingCard planKey="pro" />
        </div>

        {/* Pricing Table */}
        <div className="hidden md:block relative overflow-x-auto rounded-2xl bg-[#15211A] border border-[#1f2b26] shadow-2xl">
            <table className="w-full text-center border-collapse">
                <thead>
                    <tr className="border-b border-[#1f2b26]">
                        <th className="p-6 text-left w-1/3"></th>
                        <th className="p-6 text-xl font-bold text-white">Basic</th>
                        <th className="p-0 relative">
                            <div className="absolute top-0 left-0 w-full h-full bg-gradient-to-b from-[#B6F26F]/20 to-transparent pointer-events-none"></div>
                            <div className="p-6 relative z-10">
                                <div className="text-xl font-bold text-white mb-2">Pro</div>
                                <span className="bg-[#FFA500] text-black text-xs font-bold px-3 py-1 rounded-full uppercase tracking-wider">Best Value</span>
                            </div>
                        </th>
                    </tr>
                </thead>
                <tbody className="divide-y divide-[#1f2b26]">
                    {FEATURES_MATRIX.map((row, idx) => (
                        <tr key={idx} className="hover:bg-[#1A2922]/50 transition-colors">
                            <td className="p-5 text-left text-gray-300 font-medium pl-8 border-r border-[#1f2b26]">{row.name}</td>
                            <td className="p-5 border-r border-[#1f2b26]">{renderCell(row.basic)}</td>
                            <td className="p-5 bg-[#B6F26F]/5">{renderCell(row.pro)}</td>
                        </tr>
                    ))}
                    
                    {/* Price Row */}
                    <tr className="border-t border-[#1f2b26]">
                        <td className="p-8 text-left border-r border-[#1f2b26]"></td>
                        <td className="p-8 border-r border-[#1f2b26]">
                            <div className="text-2xl font-bold text-white">{getPrice(PLANS_INFO.basic.price)}</div>
                            <div className="text-sm text-[#B6F26F] font-bold mt-1">{getBillingLabel()}</div>
                        </td>
                        <td className="p-8 bg-[#B6F26F]/5">
                             <div className="text-2xl font-bold text-white">{getPrice(PLANS_INFO.pro.price)}</div>
                             <div className="text-sm text-[#B6F26F] font-bold mt-1">{getBillingLabel()}</div>
                        </td>
                    </tr>

                    {/* Button Row */}
                    <tr>
                        <td className="p-6 border-r border-[#1f2b26]"></td>
                        <td className="p-6 border-r border-[#1f2b26]">
                             {renderButton('basic', 'outline')}
                        </td>
                        <td className="p-6 bg-[#B6F26F]/5">
                             {renderButton('pro', 'filled')}
                        </td>
                    </tr>
                </tbody>
            </table>
        </div>

      </div>
    </div>
  );
}
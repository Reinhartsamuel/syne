
import { Loader2 } from "lucide-react";

export default function Loading() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-[#0b0b0b]">
      <div className="flex flex-col items-center gap-4">
        <Loader2 className="h-12 w-12 animate-spin text-[#B6F26F]" />
        <p className="text-sm font-medium text-gray-400 animate-pulse">Loading Cuantum...</p>
      </div>
    </div>
  );
}

import { Loader2 } from "lucide-react";

export function FullPageLoader({ text = "Loading..." }) {
  return (
    <div className="flex min-h-[50vh] w-full items-center justify-center">
      <div className="flex flex-col items-center gap-4">
        <Loader2 className="h-10 w-10 animate-spin text-[#B6F26F]" />
        <p className="text-sm font-medium text-gray-400 animate-pulse">{text}</p>
      </div>
    </div>
  );
}

export function Spinner({ size = "md", className = "" }) {
    const sizes = { sm: "h-4 w-4", md: "h-6 w-6", lg: "h-8 w-8", xl: "h-12 w-12" };
    return <Loader2 className={`${sizes[size]} animate-spin text-[#B6F26F] ${className}`} />;
}

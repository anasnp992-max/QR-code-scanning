import { useState } from 'react';
import { Utensils } from 'lucide-react';

interface SmartImageProps {
  src?: string;
  alt: string;
  className?: string;
  fallbackLabel?: string;
}

export function SmartImage({ src, alt, className = '', fallbackLabel }: SmartImageProps) {
  const [failed, setFailed] = useState(false);

  if (!src || failed) {
    return (
      <div
        className={`flex flex-col items-center justify-center bg-gradient-to-br from-slate-100 via-slate-50 to-orange-50/60 text-slate-500 ${className}`}
        aria-label={alt}
      >
        <Utensils className="w-6 h-6 text-slate-400" strokeWidth={1.5} />
        {fallbackLabel && (
          <span className="mt-1.5 text-[11px] font-medium text-slate-500 text-center px-2 line-clamp-1">
            {fallbackLabel}
          </span>
        )}
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
      loading="lazy"
    />
  );
}

import React from 'react';

interface CardProps {
  title?: string;
  children: React.ReactNode;
  className?: string;
}

export const Card: React.FC<CardProps> = ({ title, children, className = '' }) => {
  return (
    <div
      className={`p-4 sm:p-5 rounded-2xl bg-white dark:bg-[#202124] border border-[#E3DDD4] dark:border-[#34383E] shadow-card transition-colors duration-200 hover:border-[#C47A45]/35 ${className}`}
    >
      {title && (
        <h3 className="text-sm font-bold mb-2 text-[#202124] dark:text-white tracking-tight">
          {title}
        </h3>
      )}
      {children}
    </div>
  );
};

import React from 'react';

interface CardProps {
  title?: string;
  children: React.ReactNode;
  className?: string;
}

export const Card: React.FC<CardProps> = ({ title, children, className = '' }) => {
  return (
    <div
      className={`p-4 sm:p-5 rounded-2xl bg-white dark:bg-[#11203A] border border-[#E2E8F5] dark:border-[#1E3459] shadow-card transition-colors duration-200 hover:border-[#0878F9]/35 ${className}`}
    >
      {title && (
        <h3 className="text-sm font-bold mb-2 text-[#101C32] dark:text-white tracking-tight">
          {title}
        </h3>
      )}
      {children}
    </div>
  );
};

import React from 'react';

interface CardProps {
  title?: string;
  children: React.ReactNode;
  className?: string;
}

export const Card: React.FC<CardProps> = ({ title, children, className = '' }) => {
  return (
    <div className={`p-5 rounded-3xl bg-white dark:bg-[#252330] border border-surface-borderLight dark:border-surface-borderDark shadow-sm ${className}`}>
      {title && (
        <h3 className="text-sm font-semibold mb-2 text-textPrimary-light dark:text-textPrimary-dark">{title}</h3>
      )}
      {children}
    </div>
  );
};

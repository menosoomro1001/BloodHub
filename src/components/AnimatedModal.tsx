import { useEffect, useState, type ReactNode } from 'react';

interface AnimatedModalProps<T> {
  item: T | null;
  onClose?: () => void;
  closeDisabled?: boolean;
  variant?: 'dialog' | 'drawer';
  ariaLabelledBy?: string;
  ariaLabel?: string;
  zIndexClass?: string;
  children: (activeItem: T) => ReactNode;
}

export function AnimatedModal<T>({
  item,
  onClose,
  closeDisabled = false,
  variant = 'dialog',
  ariaLabelledBy,
  ariaLabel,
  zIndexClass = 'z-50',
  children,
}: AnimatedModalProps<T>) {
  const [renderedItem, setRenderedItem] = useState<T | null>(item);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (item !== null) {
      setRenderedItem(item);
      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          setVisible(true);
        });
      });
      return () => {
        window.cancelAnimationFrame(raf1);
        window.cancelAnimationFrame(raf2);
      };
    }

    setVisible(false);
    const timer = window.setTimeout(() => {
      setRenderedItem(null);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [item]);

  if (renderedItem === null) return null;

  if (variant === 'drawer') {
    return (
      <div
        className={`fixed inset-0 ${zIndexClass} flex justify-end`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={ariaLabelledBy}
        aria-label={ariaLabel}
      >
        <div
          onClick={() => {
            if (!closeDisabled) onClose?.();
          }}
          className={`fixed inset-0 bg-slate-900/50 dark:bg-black/75 transition-opacity duration-150 ease-out ${
            !closeDisabled && onClose ? 'cursor-pointer ' : ''
          }${visible ? 'opacity-100' : 'opacity-0'}`}
          aria-hidden="true"
        />
        <div
          className={`relative z-10 w-full max-w-lg h-full transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
            visible ? 'translate-x-0' : 'translate-x-full'
          }`}
        >
          {children(renderedItem)}
        </div>
      </div>
    );
  }

  return (
    <div
      className={`fixed inset-0 ${zIndexClass} flex items-center justify-center p-4`}
      role="dialog"
      aria-modal="true"
      aria-labelledby={ariaLabelledBy}
      aria-label={ariaLabel}
    >
      <div
        onClick={() => {
          if (!closeDisabled) onClose?.();
        }}
        className={`fixed inset-0 bg-slate-900/55 dark:bg-black/75 transition-opacity duration-150 ease-out ${
          !closeDisabled && onClose ? 'cursor-pointer ' : ''
        }${visible ? 'opacity-100' : 'opacity-0'}`}
        aria-hidden="true"
      />
      <div
        className={`relative z-10 w-full flex items-center justify-center transition-[transform,opacity] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] ${
          visible ? 'opacity-100 scale-100 translate-y-0' : 'opacity-0 scale-95 translate-y-2'
        }`}
      >
        {children(renderedItem)}
      </div>
    </div>
  );
}

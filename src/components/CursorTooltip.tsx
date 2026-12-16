import { useEffect, useState } from 'react';

export function CursorTooltip() {
  const [tooltip, setTooltip] = useState<{ visible: boolean; x: number; y: number; text: string }>({
    visible: false,
    x: 0,
    y: 0,
    text: 'Click for details',
  });

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) {
        setTooltip((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        return;
      }

      const pinEl = target.closest('.lifeline-request-pin-wrapper');
      const cardEl = target.closest('.lifeline-request-card');

      if (pinEl) {
        setTooltip({
          visible: true,
          x: e.clientX,
          y: e.clientY,
          text: 'Click for details',
        });
      } else if (cardEl) {
        setTooltip({
          visible: true,
          x: e.clientX,
          y: e.clientY,
          text: 'Click to Locate on the map',
        });
      } else {
        setTooltip((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      }
    };

    const handleMouseLeave = () => {
      setTooltip((prev) => (prev.visible ? { ...prev, visible: false } : prev));
    };

    window.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseleave', handleMouseLeave);

    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseleave', handleMouseLeave);
    };
  }, []);

  if (!tooltip.visible) return null;

  return (
    <div
      className="bh-cursor-tooltip"
      style={{
        left: `${tooltip.x}px`,
        top: `${tooltip.y}px`,
      }}
    >
      {tooltip.text}
    </div>
  );
}

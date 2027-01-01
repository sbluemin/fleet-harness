import { useState } from "react";
import { worldAsset } from "../../world-assets.js";

/** 따로 멈춘 동작을 선호하면 각 꽃잎이 서로 다른 자리에 머문다. */
export function Petals({ en, onCatch }: { en: boolean; onCatch: () => void }) {
  const [caught, setCaught] = useState<number[]>([]);
  return (
    <div className="the-world-festival-petals">
      {Array.from({ length: 10 }, (_, i) => caught.includes(i) ? null : (
        <button type="button" key={i} aria-label={(en ? "Catch petal " : "꽃잎 줍기 ") + (i + 1)}
          style={{
            left: (5 + i * 9.5) + "%", top: (10 + 14 * ((i * 3) % 6)) + "%",
            animationDelay: -i * 2.76 + "s", animationDuration: 8 + (i % 4) * 1.36 + "s",
          }}
          onClick={() => { setCaught(prev => [...prev, i]); onCatch(); }}>
          <img src={worldAsset("activities/festival/petal.webp")} alt="" draggable={false} />
        </button>
      ))}
    </div>
  );
}

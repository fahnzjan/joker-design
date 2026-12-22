import { useId } from "react";

function FilmReel({ x }: { x: number }) {
  return (
    <g transform={`translate(${x} 45)`}>
      <circle r="19" fill="#28252a" stroke="#28252a" strokeWidth="3" />
      <g className="projector-reel">
        <circle r="18" fill="#ffe1b6" stroke="#fff0d6" strokeWidth="1.4" />
        {[0, 72, 144, 216, 288].map((angle) => (
          <circle key={angle} cy="-10.5" r="4.3" transform={`rotate(${angle})`} fill="#393139" />
        ))}
        <circle r="3" fill="#d27550" />
      </g>
    </g>
  );
}

export function VideoProgress({ queued }: { queued: boolean }) {
  const id = useId();
  return (
    <div className="video-progress" role="status" aria-label={queued ? "视频排队中" : "视频生成中"}>
      <svg viewBox="0 0 200 140" aria-hidden="true">
        <defs>
          <linearGradient id={id} x2="0" y2="1">
            <stop stopColor="#ffae6c" />
            <stop offset="1" stopColor="#ff6144" />
          </linearGradient>
          <linearGradient id={id + "-light"}>
            <stop stopColor="#fff1bc" stopOpacity=".62" />
            <stop offset="1" stopColor="#ffab64" stopOpacity="0" />
          </linearGradient>
        </defs>
        <ellipse
          className="projector-shadow"
          cx="93"
          cy="117"
          rx="36"
          ry="4"
          fill="#120e17"
          opacity=".55"
        />
        <g className={queued ? "projector-rest" : "projector-active"}>
          <FilmReel x={73} />
          <FilmReel x={113} />
          <path
            d="M76 98l-3 10h7l3-10m20 0 3 10h7l-3-10"
            fill="#ffc889"
            stroke="#ffc889"
            strokeLinejoin="round"
            strokeWidth="3"
          />
          <path d="M123 71h9l12-6v29l-12-6h-9" fill="#de5036" />
          <rect x="142" y="63" width="6" height="33" rx="3" fill="#ffbc78" />
          <rect x="57" y="56" width="72" height="46" rx="13" fill="#bc402c" />
          <rect x="57" y="55" width="72" height="43" rx="13" fill={`url(#${id})`} />
          <path
            d="M65 65q1-4 6-4h8"
            fill="none"
            stroke="#ffe1ae"
            strokeLinecap="round"
            strokeWidth="3"
          />
          <g fill="#30212b">
            {queued ? (
              <path
                d="M73 78q5 5 10 0m20 0q5 5 10 0"
                fill="none"
                stroke="#30212b"
                strokeWidth="3"
                strokeLinecap="round"
              />
            ) : (
              <g className="projector-eyes">
                <rect x="75" y="71" width="7" height="11" rx="3.5" />
                <rect x="104" y="71" width="7" height="11" rx="3.5" />
              </g>
            )}
            <path
              d="M88 81q5 7 10 0"
              stroke="#30212b"
              strokeWidth="2.5"
              strokeLinecap="round"
              fill="none"
            />
            <ellipse cx="71" cy="84" rx="5" ry="2.5" fill="#ffcf95" />
            <ellipse cx="115" cy="84" rx="5" ry="2.5" fill="#ffcf95" />
          </g>
          {queued ? (
            <g fill="#ffce96">
              {[0, 1, 2].map((i) => (
                <circle
                  key={i}
                  cx={149 + i * 10}
                  cy="44"
                  r="2.8"
                  style={{ animationDelay: i * 0.18 + "s" }}
                  className="projector-dot"
                />
              ))}
            </g>
          ) : (
            <>
              <path
                className="projector-beam"
                d="M148 68l52-26v74l-52-25z"
                fill={`url(#${id}-light)`}
              />
              {[
                [166, 73, 1],
                [182, 88, 0.55],
                [39, 62, 0.6],
              ].map(([x, y, s], i) => (
                <g key={x} transform={`translate(${x} ${y}) scale(${s})`}>
                  <path
                    className="projector-star"
                    style={{ animationDelay: -i * 0.48 + "s" }}
                    fill="#fff0bd"
                    d="M0-10Q1-1 8 0Q1 1 0 10Q-1 1-8 0Q-1-1 0-10"
                  />
                </g>
              ))}
            </>
          )}
        </g>
      </svg>
    </div>
  );
}

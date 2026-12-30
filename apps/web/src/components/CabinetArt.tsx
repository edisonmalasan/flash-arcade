import { memo, type ReactNode } from "react";

// Original 256 × 128 marquees. Layers also supply the motion planes for the spotlight.
function Sky({ colors }: { colors: string[] }) {
  return (
    <>
      {colors.map((fill, i) => (
        <rect key={i} y={Math.round((128 * i) / colors.length)} width="256" height="128" fill={fill} />
      ))}
    </>
  );
}

function Cloud({ x, y, size = 1 }: { x: number; y: number; size?: number }) {
  return (
    <path
      transform={`translate(${x} ${y}) scale(${size})`}
      d="M0 12h6V9h7V6h4V2h6V0h10v3h5v5h9v2h4v2h8v2H0zM7 16h23v1H7zm43 1h14v1H50z"
    />
  );
}

function Sun({ x, y, r, fill }: { x: number; y: number; r: number; fill: string }) {
  return (
    <path
      fill={fill}
      transform={`translate(${x} ${y}) scale(${r / 32})`}
      d="M-8-32H8v2h6v2h4v3h4v3h3v4h3v4h2v6h2V8h-2v6h-2v4h-3v4h-3v3h-4v3h-4v2H8v2H-8v-2h-6v-2h-4v-3h-4v-3h-3v-4h-3v-4h-2V8h-2V-8h2v-6h2v-4h3v-4h3v-3h4v-3h4v-2h6z"
    />
  );
}

function Stars() {
  return (
    <g fill="#fff7d5" className="sparkles">
      {[...Array(38)].map((_, i) => (
        <rect
          key={i}
          x={(i * 79) % 253}
          y={(i * i * 7) % 81}
          width={i % 3 ? 1 : 2}
          height={i % 3 ? 1 : 2}
        />
      ))}
      <path d="M50 42h3v-3h1v3h3v1h-3v3h-1v-3h-3zM201 17h2v-2h2v2h2v2h-2v2h-2v-2h-2zM157 35h2v-2h1v2h2v1h-2v2h-1v-2h-2z" />
    </g>
  );
}

function Mirror({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <g transform="translate(256 0) scale(-1 1)">{children}</g>
    </>
  );
}

function Palm() {
  return (
    <path d="M0 0h-8v2h-5v4h-4v5l6-5v3l8-6-4 7v6l4-5v3L1 5l4 15 1 12-2 14h7L9 24 4 4l6 7V8l6 7V9l-5-6 11 3-3-5-7-3H6l7-5h5l-2-3H8L1-4l-6-7h-8l-3 2 8 2z" />
  );
}

function Battleship() {
  return (
    <>
      <Sky
        colors={[
          "#bd4547",
          "#e6533b",
          "#fb7435",
          "#ff9137",
          "#ffac46",
          "#ffc85b",
          "#ffe298",
          "#5b8195",
          "#28708b",
          "#164762",
        ]}
      />
      <Sun x={107} y={61} r={45} fill="#ffca56" />
      <Sun x={107} y={61} r={37} fill="#fff3b0" />
      <g fill="#ffb649">
        <Cloud x={-12} y={25} size={1.5} />
        <Cloud x={158} y={10} size={0.7} />
        <Cloud x={179} y={13} size={1.8} />
      </g>
      <g fill="#ffdb79">
        <Cloud x={38} y={43} size={0.8} />
        <Cloud x={173} y={45} size={1.7} />
      </g>
      <path fill="#ff9842" d="M0 51h78v2H0zm50 5h42v1H50zm71-19h38v2h-38zm11-4h12v1h-12zM47 61h63v2H47z" />
      <path
        fill="#cc6445"
        d="M0 76l20-17 7 3 9-9 15 12 8 2 11 8 20 3 39 5 44-12 22-13 10 4 20-19 19 10 12-7v47H0z"
      />
      <path
        fill="#834453"
        d="M0 67l15-6 16 13 13-6 9 1 11 9 34 8 74-4 16-13 9 4 17-8 12 2 18-11 12 1v36H0z"
      />
      <g fill="#3c354e">
        <path d="M0 75h19v3h7v2h8v-3h11v4h9v4h13v4h125v-4h11v-5h13v-3h5v-4h8v-4h13v-6h15v33H0z" />
        <g transform="translate(26 57) scale(.6)">
          <Palm />
        </g>
        <g transform="translate(217 62) scale(.4)">
          <Palm />
        </g>
      </g>
      <path fill="#438599" d="M0 92h256v25H0z" />
      <path
        fill="#ffc15b"
        d="M0 92h256v2H0zM33 96h111v2H33zm31 4h82v2H64zm-26 8h73v2H38zm34 7h45v3H72zm-16 6h34v2H56z"
      />
      <path
        fill="#14506a"
        d="M0 97h49v2H0zm8 6h48v2H8zm20 9h77v2H28zm81-3h109v4H109zm46-8h84v6h-84zm10 14h67v5h-67z"
      />
      <g className="flyby" fill="#382b3d">
        <path d="M55 24h5l6-3h6l-4 3h9l3-3h3l-1 4 2 2h-5l-2-1h-9l6 5h-5l-9-5h-7zM26 35h6l5-3h3l-2 3h7l3-3v5H37l4 4h-3l-6-4h-8zM86 13h3l4-2h3l-2 2h6l2-2h1v4h-9l4 3h-3l-5-3h-6z" />
        <path fill="#ffe4a1" d="M85 24h44v1H85zm22-11h24v1h-24zM51 35h17v1H51z" />
      </g>
      <g className="sprite">
        <path stroke="#362b3a" fill="none" d="M74 83l62-52 44 44 3-19 26 32M136 31v38" />
        <path
          fill="#202534"
          d="M54 83V64h1v19h34V71h16v-8h13V51h6v-7h8V32h3V19h2v13h4v12h6v9h4v14h5V54h12v14h8v5h9v6h11v3h20v6l-9 12H62L39 81z"
        />
        <path fill="#713542" d="M42 84l60 4h110l-7 10-142 1z" />
        <path fill="#172638" d="M52 86l83 4 78-2-6 10H65z" />
        <path
          fill="#425875"
          d="M48 83l67 3h96v3h-93l-44-1 11 10H68zM97 73h75v10H97zM117 63h31v9h-31zM122 51h20v10h-20z"
        />
        <path
          fill="#8091a1"
          d="M94 73h9v11h-9zm18-7h14v6h-14zm6-3h26v2h-26zm3-10h5v7h-5zm7-10h5v7h-5zm16 29h12v11h-12zm12-14h5v9h-5z"
        />
        <path
          fill="#ffbe64"
          d="M38 80l48 2v2l-48-2zm55-8h22v2H93zm19-7h10v2h-10zm6-4h22v2h-22zm2-10h24v2h-24zm7-8h15v2h-15zm29 13h5v2h-5z"
        />
        <path
          fill="#171f2b"
          d="M119 54h26v3h-26zm9-8h14v2h-14zm-6-6h24v2h-24zm-4 8h30v1h-30zm-10 19h35v2h-35zm8 7h24v9h-24zm14-41h13v1h-13zm37 27h17v2h-17zm11-11h2v26h-2z"
        />
        <path fill="#ee3e26" d="M137 21h8v2h12l-4 4 4 3h-12v-2h-8z" />
        <path fill="#fff4c0" d="M138 23h4v3h-4zm-15 31h2v2h-2zm5 0h2v2h-2zm5 0h2v2h-2zm5 0h2v2h-2z" />
        {[0, 1].map((i) => (
          <g key={i} transform={`translate(${i * 29} ${i * -5})`}>
            <path fill="#172638" d="M71 84v-8h3v-4h13v3h4v9zM73 77L48 68v-3l28 9z" />
            <path fill="#73869b" d="M72 76h12v5H72zM49 65l26 8v2l-26-9z" />
            <path fill="#ffcc7f" d="M73 72h14v2H73z" />
          </g>
        ))}
        <path fill="#1b2a3c" d="M171 85v-6h6v-4h10v3l17-6v3l-14 6v4z" />
        <path
          fill="#ffdb8e"
          d="M177 75h10v2h-10zm-85 15h3v2h-3zm7 0h3v2h-3zm7 0h3v2h-3zm30 2h3v2h-3zm7 0h3v2h-3zm7 0h3v2h-3z"
        />
      </g>
      <path
        className="waves"
        fill="#fff6c7"
        d="M32 92h9v2h8v-4h4v4h7v3h15v2h20v2H53v-3h-9v-2H32zm55 12h51v2H87zm54-5h51v-2h11v-3h11v2h9v2h-11v2h-40v1h-31zM41 114h25v2H41zm63 3h26v2h-26zm44-3h18v2h-18z"
      />
      <g className="foreground" fill="#101c2a">
        <g transform="translate(234 47) scale(1.6)">
          <Palm />
        </g>
        <g transform="translate(212 76) scale(.86)">
          <Palm />
        </g>
        <path d="M0 83l15 9-6 1 21 15-3-5 16 11 14 2 11 7 34 5H0zm145 45 18-6 10 1 18-8 15-4-18-7 10 1 10 4-5-9 17 9 14-9 22-7v35z" />
      </g>
    </>
  );
}

function Castle() {
  return (
    <>
      <Sky
        colors={["#352868", "#534192", "#7856bd", "#9971d4", "#ce8ade", "#ffafbf", "#ffda9d", "#bc6b98"]}
      />
      <Sun x={161} y={48} r={34} fill="#fff0d4" />
      <Stars />
      <g fill="#ffc3dd">
        <Cloud x={-10} y={37} size={1.7} />
        <Cloud x={184} y={55} />
      </g>
      <path fill="#8051a1" d="M0 92l44-40 33 32 33-12 51 11 44-45 16 14 15-25 20 22v79H0z" />
      <path fill="#543475" d="M0 65l21 14 19-7 25 10 24 20 48-17 32 12 40-23 16 9 31-20v65H0z" />
      <path fill="#291f4c" d="M0 128V98l47 11 36-17 24 3 10-7 38 4 22 10 35 15 44-22v33z" />
      <g className="sprite">
        {[75, 98, 128, 158, 181].map((x, i) => (
          <g key={x} transform={`translate(${x} ${[74, 53, 35, 53, 74][i]})`}>
            <path fill="#38245f" d="M-10 32V5h-2v-6l12-20 12 20v6h-2v27z" />
            <path fill="#bc8cd7" d="M-9 30V5h6v25zM-10 2h17v3h-17z" />
            <path fill="#7251a4" d="M-5 6H4v23h-9z" />
            <path fill="#ff6b73" d="M-11-1 0-20l-3 19zM0-19v-9l15 3-13 4v2z" />
            <path fill="#ffdc97" d="M-1 10h3v7h-3zM-12 0h24v2h-24zM-1-22h2v5h-2z" />
          </g>
        ))}
        <path fill="#271c47" d="M79 97V79h9v4h6v-5h8v-9h7v-9h7v4h6v-4h12v4h6v-4h7v9h7v9h8v5h6v-4h9v19z" />
        <path fill="#9863ad" d="M85 94v-8h23V74h6v-6h28v6h6v12h23v8z" />
        <path fill="#ffbe74" d="M111 97V81l17-14 17 14v16z" />
        <path fill="#32204e" d="M115 97V82l13-10 13 10v15z" />
        <path fill="#ffc472" d="M122 97V84l6-5 6 5v13l-12 10h16l-8 7H99l23-15z" />
      </g>
      <g fill="#181630" className="foreground">
        <Mirror>
          <path d="M0 128V33l22 38h-9l16 18h-9l19 21h-9l50 18zM38 128l17-23h-7l12-18 12 18h-7l13 23z" />
        </Mirror>
      </g>
    </>
  );
}

function Mech() {
  return (
    <>
      <Sky colors={["#071835", "#102954", "#194277", "#226599", "#2485ad", "#4ecce0", "#afeffc"]} />
      <Stars />
      <Sun x={70} y={55} r={36} fill="#56c4e2" />
      <g fill="#174675">
        <Mirror>
          <path d="M0 97V53h6V35h2v18h6v17h12V60h4V43h1v17h8v39h7V76h9V63h7v12h5v39h21v14H0z" />
        </Mirror>
      </g>
      <g className="flyby" fill="#ff9d56">
        <path d="M0 78l85-35-36 17zM186 69l70-39-30 22zM158 34l56-32-41 27z" />
      </g>
      <g className="sprite">
        <Mirror>
          <path fill="#081631" d="M128 128H40V87l14-9h-7V60l14-14h22l17 11h5V40l-8-30 17 18h14z" />
          <path
            fill="#3465a0"
            d="M48 72V60l14-13h20l17 14v18H69zM53 93l22-10 5 45H47zM83 84l17-10 28 13v39zM108 51V32h20v12z"
          />
          <path
            fill="#79d6ee"
            d="M49 66v-5l14-13h19L71 63zM98 10l12 26-4 3zM111 37l7-7h10v8zM84 89l16-12 23 11v7l-20-9z"
          />
          <path fill="#1e3c6a" d="M58 70l13-4h16l8 9H70zM89 99l18 6 16 23h-17zM112 61v-7l16 5v17z" />
          <path fill="#ff653e" d="M106 47l20 5v6l-16-4zM54 71l7 3v4l-7-3zM117 101h11v13z" />
          <path fill="#fff4aa" d="M109 49l14 4v2l-12-3zM119 102h9v6z" />
          <path fill="#102343" d="M17 128V98l12-14h27l9 10v34z" />
          <path fill="#4a88b5" d="M18 104v-6l11-12h25l8 7H37z" />
          <path fill="#96faff" d="M21 111h5v10h-5zm9-5h5v10h-5zm9-4h5v10h-5z" />
        </Mirror>
      </g>
    </>
  );
}

function Farm() {
  return (
    <>
      <Sky colors={["#38abd4", "#57c6e2", "#80dbe1", "#b0eddc", "#ffefaf", "#abdc56", "#80bb4a"]} />
      <Sun x={185} y={33} r={24} fill="#fff4a2" />
      <g className="flyby" fill="#fffce5">
        <Cloud x={12} y={18} size={1.7} />
        <Cloud x={136} y={38} size={0.7} />
        <Cloud x={208} y={19} size={1.4} />
      </g>
      <path fill="#81bf55" d="M0 72l46-19 43 16 49 8 55-10 38-17 25 6v72H0z" />
      <path fill="#438653" d="M0 53l22 8 25 16 48 7 42 2 67-14 52-7v63H0z" />
      <path fill="#dce96a" d="M0 76l100 17 54-3 102-14v52H0z" />
      <path fill="#90c646" d="M0 79l111 16-44 33H0zm256 0L131 97l48 31h77z" />
      <path
        fill="#549b3c"
        d="M0 89l95 8L0 99zm0 34 98-23-72 28H0zm256-33-106 7 106 3zm0 30-108-20 63 28h45z"
      />
      <g className="sprite">
        <path fill="#95523f" d="M163 87V43l12-11h14l10 11v44z" />
        <path fill="#eee2bc" d="M165 87V45h31v42z" />
        <path fill="#c49c86" d="M185 87V45h9v42zM165 52h32v3h-32zm0 11h32v3h-32z" />
        <path fill="#7f2d2d" d="M69 93V59l12-19 21-12h48l19 10 10 21v34z" />
        <path fill="#ed4c37" d="M72 93V61l11-19 20-11 21 11 10 19v32z" />
        <path fill="#343b56" d="M99 29h53l19 10 10 22h-47l-10-19z" />
        <path fill="#545f77" d="M109 32h43l16 8h-44z" />
        <path fill="#b03b2d" d="M139 66h7v25h-7zm11 0h7v25h-7zm11 0h7v25h-7z" />
        <path
          fill="#fff1cd"
          d="M64 62l13-23 26-14 25 14 12 23h-6l-10-20-21-11-22 12-11 19zM72 61h62v4H72zM84 61h38v32H84zm10-18h18v14H94z"
        />
        <path fill="#5d2c30" d="M97 46h12v8H97zm-9 20h30v27H88z" />
        <path stroke="#ffe6be" strokeWidth="3" d="M87 66l31 27m0-27L87 93M103 65v28" />
        <path fill="#ffdf9c" d="M101 93h17l16 9-13 5 36 21H91l19-18-8-7 8-4z" />
      </g>
      <g className="foreground">
        <Mirror>
          <path fill="#965236" d="M0 111l60-13v5L0 119zm19 11V94h7v28zm28-10V89h6v23z" />
          <path fill="#30713d" d="M0 104l16 7-3-23 14 22 17-15-4 19 23-9-10 16 28 7H0z" />
          <path fill="#ffc237" d="M20 88h8v-6h11v6h7v12h-7v7H28v-7h-8z" />
          <path fill="#8a4325" d="M27 89h12v11H27z" />
        </Mirror>
      </g>
    </>
  );
}

function Monsters() {
  return (
    <>
      <Sky colors={["#243434", "#385444", "#638148", "#b9bc49", "#f1da6d", "#779347"]} />
      <g className="foreground" fill="#233c39">
        <Mirror>
          <path d="M0 5l12 6 13 29 27-8-24 18 5 24 28 7 15 47H0zM26 9l39 5-10 7zM34 88l25-31-5 35z" />
        </Mirror>
      </g>
      <g className="sprite">
        <Mirror>
          <path fill="#112e31" d="M128 40L89 28 62 49l20-1-25 25h10L46 90l22 3-23 35h83z" />
          <path fill="#55ac48" d="M128 42l-36-5 8 8-22 8 7 4-15 16h7L60 86l25 2-23 30 33 10h33z" />
          <path fill="#afdb49" d="M128 36L95 20l8 16-23-4 19 17 26 11-8 23 11-6z" />
          <path fill="#fff2cb" d="M94 40L66 23l11 28 13 6zM92 61l27 9-15 13-13-6z" />
          <path fill="#172433" d="M104 64h10v12h-10zM128 87L90 83l11 32 27 10z" />
          <path fill="#fff2cb" d="M94 84l8 18 5-17zm22 32 5-14 5 19z" />
        </Mirror>
      </g>
    </>
  );
}

function Pet() {
  return (
    <>
      <Sky colors={["#bb6499", "#ed84ad", "#ffacb9", "#ffcfc2", "#ffeecc"]} />
      <Stars />
      <g fill="#fff1e3">
        <Cloud x={-16} y={66} size={1.5} />
        <Cloud x={175} y={68} size={1.8} />
      </g>
      <g className="sprite">
        <Mirror>
          <path fill="#673757" d="M128 37h-24L80 16H68v48l-7 10v27l28 27h39z" />
          <path fill="#fff4dd" d="M128 42h-27L74 23v42l-7 9v25l20 20h41z" />
          <path fill="#eea09e" d="M80 36v23l13-11zM78 92h15v7H78z" />
          <path fill="#733849" d="M90 72h5v-6h12v6h4v14H90zM128 81h-8l6 7-6 7h-10v5h12l6-6z" />
          <path fill="#fff" d="M94 71h7v7h-7z" />
          <path fill="#d93065" d="M128 110l-19-5v22l19-7zM31 44v-7h8v5h6v-5h8v10L42 58 31 47z" />
        </Mirror>
      </g>
    </>
  );
}

function Restaurant() {
  return (
    <>
      <Sky colors={["#763634", "#ad3d37", "#f17c50", "#ffb861", "#ffce8a"]} />
      <Mirror>
        <path fill="#602f3b" d="M0 128V20h67v108z" />
        <path fill="#ffc377" d="M0 117V34h56v83z" />
        <path fill="#2b4354" d="M0 105V45h23v60zm30 0V45h20v60z" />
        <path fill="#ffda95" d="M0 69h55v4H0z" />
      </Mirror>
      {Array.from({ length: 13 }, (_, i) => (
        <path
          key={i}
          transform={`translate(${i * 20} 0)`}
          fill={i % 2 ? "#ffefbd" : "#dc3d2f"}
          d="M0 0h20v22l-5 6H5l-5-6z"
        />
      ))}
      <path fill="#6f322f" d="M0 107h256v21H0z" />
      <g className="sprite">
        <path
          fill="#763434"
          d="M66 112l10-18h104l11 18zM70 73h116v22H70zM67 62l9-15 23-13h58l23 13 9 15v9H67z"
        />
        <path fill="#ffb341" d="M73 64l9-15 20-10h52l20 10 9 15zM77 100h102l4 7H73z" />
        <path fill="#fff1bb" d="M91 50h7v3h-7zm19-6h7v3h-7zm14 11h7v3h-7zm19-9h7v3h-7zm15 9h7v3h-7z" />
        <path fill="#ed4c2c" d="M68 69h119v8H68z" />
        <path fill="#ffcb3f" d="M73 79h110l-13 4h-35l-15 9-9-9H73z" />
        <path fill="#90c538" d="M65 91h124l-12 8-20-4-14 5-24-5-23 5-11-4-11 3z" />
      </g>
    </>
  );
}

function City() {
  return (
    <>
      <Sky colors={["#15355a", "#145a74", "#268e95", "#49bc9c", "#a2dc96", "#ffda83"]} />
      <Stars />
      <Sun x={174} y={58} r={36} fill="#fce99c" />
      {[28, 52, 84, 60, 102, 50, 70, 37, 61].map((height, i) => (
        <g key={i} transform={`translate(${i * 29} ${128 - height})`}>
          <path fill="#132644" d={`M0 128V8h6V0h8v-12h2V0h8v8h6v120z`} />
          <path fill="#225e71" d="M1 8h11v120H1z" />
          {Array.from({ length: Math.floor(height / 11) }, (_, j) => (
            <path
              key={j}
              className="sparkles"
              transform={`translate(0 ${11 * j})`}
              fill={(j + i) % 3 ? "#4dc8ba" : "#ffd171"}
              d="M4 11h5v5H4zm11 0h4v5h-4zm7 0h4v5h-4z"
            />
          ))}
        </g>
      ))}
      <g className="sprite">
        <Sun x={128} y={75} r={35} fill="#f6a630" />
        <Sun x={128} y={72} r={31} fill="#ffdf63" />
        <Sun x={128} y={72} r={25} fill="#eca129" />
        <path
          fill="#fff4aa"
          d="M125 51h6v5h10v6h-22v6h17v4h5v12h-10v6h-6v-6h-11v-6h21v-5h-17v-3h-5V56h12z"
        />
      </g>
    </>
  );
}

function WildOnes() {
  return (
    <>
      <Sky colors={["#51283f", "#964052", "#e96b45", "#ff9b47", "#ffd15c"]} />
      <path
        fill="#ffcf64"
        d="M0 44l80 18-16-33 34 22 17-40 14 45 58-41-10 37 79-14-51 34 51 8-87 48H47l21-52z"
      />
      <path
        className="flyby"
        fill="#fff8ba"
        d="M35 70l52 10-16-25 50 15 6-29 20 23 49-21-11 28 48-5-41 28 29 24H48l23-29z"
      />
      <g transform="rotate(-14 128 76)">
        <g className="sprite">
          <path fill="#172034" d="M108 43V26h40v20l17 11 8 20-5 23-21 18h-38l-20-18-7-20 8-24z" />
          <path fill="#3c5270" d="M89 85V68l19-18h17l-20 17zM112 31h29v7h-29zM112 101l39-12-10 17z" />
          <path fill="#fff1c5" d="M100 60l16-8-16 18zM124 26V10h27v6h-19v10z" />
          <path
            className="sparkles"
            fill="#fffbd6"
            d="M149 5l10 5 9-8-2 9 14 5-14 2-4 12-6-10-14 1 10-7z"
          />
          <path fill="#f45a3d" d="M121 50h14l6 17 17 6-17 5-6 16h-14l-5-16-16-5 16-6z" />
        </g>
      </g>
      <g className="foreground" fill="#302038">
        <Mirror>
          <path d="M0 128V64l29 20-8 3 31 20 8-13 15 23 42 11z" />
        </Mirror>
      </g>
    </>
  );
}

function Ninja() {
  return (
    <>
      <Sky colors={["#381c3c", "#73213c", "#bc303e", "#eb4641", "#ff8556"]} />
      <Sun x={130} y={64} r={54} fill="#ffd09c" />
      <path fill="#b22b3e" d="M0 78l40-24 26 20 38-9 22 18 46-24 22 9 32-21 30 29v52H0z" />
      <g fill="#491d37">
        <Mirror>
          <path d="M0 128V95h31v-8H18l20-11v-8H22l18-7 9-22 9 22 19 7H59v8l24 11H68v41z" />
        </Mirror>
      </g>
      <g className="sprite">
        <path fill="#151629" d="M52 128l10-10 36-17-12-35 6-22 20-17h32l21 17 6 24-14 33 38 17 9 10z" />
        <path fill="#30304d" d="M93 53l23-20h29l-33 18zM95 84l20 17-11 2zm18 25 44-21-13 17-45 23H83z" />
        <path fill="#f8a873" d="M96 65l32 8 32-8-6 16-26 1-26-1z" />
        <path fill="#191424" d="M102 68l22 5-7 5h-7zm52 0-22 5 7 5h7z" />
        <path
          className="waves"
          fill="#e9273d"
          d="M90 52h77v12H90L49 47 7 51l47-12zm67 51-12 12-49 13 46-16z"
        />
        <path fill="#e9c5aa" d="M118 49h21v17h-21z" />
        <path fill="#201930" d="M128 50l2 6 7 2-7 2-2 5-2-5-6-2 6-2z" />
      </g>
    </>
  );
}

function Garage() {
  return (
    <>
      <Sky colors={["#1a2552", "#344f9b", "#6c77d3", "#ff9e96", "#ffcd8a", "#424061", "#22213e"]} />
      <Sun x={128} y={60} r={42} fill="#ffe0a1" />
      <g className="foreground">
        <Mirror>
          <path fill="#18203e" d="M0 18l69 42v30L0 117z" />
          <path fill="#68c2f5" d="M0 42l69 25v3L0 54zm0 36 69 1v3L0 90zM54 128l32-21 3 3-18 18z" />
        </Mirror>
      </g>
      <g className="sprite">
        <Mirror>
          <path fill="#151932" d="M128 44H91L72 70 52 84v32h29v-10h47z" />
          <path fill="#2554bf" d="M128 48H93L78 71 56 82v19h72z" />
          <path fill="#a9f4ff" d="M128 51H96L81 72h47zM58 82h70v3H58z" />
          <path fill="#284471" d="M128 51h-8L98 70h30z" />
          <path fill="#fff7d3" d="M60 86h26l6 8H60z" />
          <path fill="#131e3f" d="M128 88h-30l8 11h22z" />
        </Mirror>
      </g>
    </>
  );
}

function Blocks() {
  return (
    <>
      <Sky colors={["#113d5a", "#1a5467", "#216b7b", "#2a9199"]} />
      <Stars />
      <g className="sprite">
        {["0100400020", "0133410220", "2113403321", "2220443311"].map((row, y) =>
          [...row].map((cell, x) =>
            cell === "0" ? null : (
              <g key={x + y * 10} transform={`translate(${8 + 24 * x} ${32 + 24 * y})`}>
                <rect
                  fill={["", "#4ae4cd", "#f5b340", "#ff687f", "#9f8aff"][+cell]}
                  width="22"
                  height="22"
                />
                <path fill="#fff" opacity=".5" d="M0 0h22l-5 5H5v12l-5 5z" />
                <path opacity=".3" d="M22 0v22H0l5-5h12V5z" />
              </g>
            ),
          ),
        )}
      </g>
    </>
  );
}

function Club() {
  return (
    <>
      <Sky colors={["#211643", "#441b68", "#6e2589", "#b03698", "#e848aa"]} />
      <Stars />
      <Mirror>
        <path fill="#ff99ec" opacity=".5" d="M4 128l81-128h30L13 128zm26 0L210 0h14L36 128z" />
        <path fill="#201638" d="M0 128V75h16v35h6V82h16v26h7V63h16v52h6V89h14v39z" />
      </Mirror>
      <g className="sprite">
        <Sun x={128} y={69} r={47} fill="#17143c" />
        <Sun x={128} y={69} r={38} fill="#73e3fb" />
        <Sun x={128} y={69} r={32} fill="#39205a" />
        <Sun x={128} y={69} r={19} fill="#f26abb" />
        <Sun x={128} y={69} r={6} fill="#17143c" />
        <path fill="#fff9ef" d="M120 27h14v14h-14zm-30 35h10v10H90zm30 35h14v14h-14zm36-35h10v10h-10z" />
      </g>
    </>
  );
}

const scenes: Record<string, () => ReactNode> = {
  "empires-and-allies": Battleship,
  "social-empires": Castle,
  "social-wars": Mech,
  farmville: Farm,
  "backyard-monsters": Monsters,
  "pet-society": Pet,
  "restaurant-city": Restaurant,
  "millionaire-city": City,
  "wild-ones": WildOnes,
  "ninja-saga": Ninja,
  "car-town": Garage,
  "tetris-battle": Blocks,
  "neon-nights-club": Club,
};

export const CabinetArt = memo(function CabinetArt({ slug }: { slug: string }) {
  const Scene = Object.hasOwn(scenes, slug) ? scenes[slug] : Stars;
  return (
    <svg
      className="art"
      aria-hidden="true"
      viewBox="0 0 256 128"
      preserveAspectRatio="xMidYMid slice"
      shapeRendering="crispEdges"
    >
      <Scene />
    </svg>
  );
});

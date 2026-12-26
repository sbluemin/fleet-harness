#!/usr/bin/env python3
"""
제독 작전 무대 표제 글꼴(Noto Serif KR Black 900) 부분 글꼴 생성 스크립트.

Google Fonts 공식 저장소(google/fonts, SIL OFL 1.1)의 NotoSerifKR[wght].ttf에서
wght=900 정적 인스턴스를 추출한 뒤 다음 두 계층으로 .woff2 부분 글꼴을 만든다.
  1. admiral-display-core.woff2 — 고정 표제 문구 + ASCII + 기본 문장부호(무대와 함께 즉시 사용)
  2. admiral-display-ko-01..16.woff2 — KS X 1001 상용 한글 2,350자(core 제외)를
     unicode-range 조각으로 분할해 화면에 실제로 나타난 글자가 든 조각만 브라우저가 내려받는다.

실행:
  uvx --with 'fonttools[woff]' python3 runtime/fleet-screen/features/admiral/client/stage/fonts/build-display-font.py
"""
from __future__ import annotations

import os
import pathlib
import tempfile
import urllib.request
from fontTools.subset import Options, Subsetter, load_font, save_font
from fontTools.varLib.instancer import instantiateVariableFont

FONT_URL = "https://raw.githubusercontent.com/google/fonts/main/ofl/notoserifkr/NotoSerifKR%5Bwght%5D.ttf"
OFL_URL = "https://raw.githubusercontent.com/google/fonts/main/ofl/notoserifkr/OFL.txt"

OUT_DIR = pathlib.Path(__file__).resolve().parent
NUM_KO_CHUNKS = 16

# 고정 표제·도장·버튼 문구와 기호(중복 자동 제거)
CORE_EXTRA_TEXT = (
    "작전입안개시전함대출항권일지닻을올립니다조금더길게누르십시오"
    "〈〉《》「」『』…·—–‘’“”×"
)


def ks_x_1001_hangul() -> list[int]:
    """KS X 1001(EUC-KR 0xB0A1..0xC8FE) 상용 한글 음절 2,350자의 유니코드 코드포인트 목록."""
    cps: list[int] = []
    for lead in range(0xB0, 0xC9):
        for trail in range(0xA1, 0xFF):
            ch = bytes([lead, trail]).decode("euc-kr")
            cp = ord(ch)
            if 0xAC00 <= cp <= 0xD7A3:
                cps.append(cp)
    cps.sort()
    assert len(cps) == 2350, f"expected 2350 KS X 1001 syllables, got {len(cps)}"
    return cps


def format_unicode_range(codepoints: list[int]) -> str:
    """연속 구간을 U+XXXX-YYYY 형태로 압축한 CSS unicode-range 문자열."""
    if not codepoints:
        return ""
    sorted_cps = sorted(set(codepoints))
    ranges: list[str] = []
    start = prev = sorted_cps[0]
    for cp in sorted_cps[1:]:
        if cp == prev + 1:
            prev = cp
        else:
            ranges.append(f"U+{start:04X}" if start == prev else f"U+{start:04X}-{prev:04X}")
            start = prev = cp
    ranges.append(f"U+{start:04X}" if start == prev else f"U+{start:04X}-{prev:04X}")
    return ", ".join(ranges)


def subset_to_woff2(static_ttf: pathlib.Path, codepoints: list[int], dest: pathlib.Path) -> int:
    options = Options()
    options.flavor = "woff2"
    options.layout_features = ["kern", "palt", "halt"]
    options.desubroutinize = False
    options.hinting = False
    options.drop_tables += ["DSIG"]
    font = load_font(str(static_ttf), options)
    subsetter = Subsetter(options=options)
    subsetter.populate(unicodes=codepoints)
    subsetter.subset(font)
    save_font(font, str(dest), options)
    font.close()
    return dest.stat().st_size


def main() -> None:
    with tempfile.TemporaryDirectory(prefix="admiral-display-font-") as tmp_str:
        tmp = pathlib.Path(tmp_str)
        var_ttf = tmp / "NotoSerifKR-var.ttf"
        static_ttf = tmp / "NotoSerifKR-Black-900.ttf"
        ofl_path = OUT_DIR / "NotoSerifKR-OFL.txt"

        print(f"Downloading {OFL_URL} ...")
        urllib.request.urlretrieve(OFL_URL, ofl_path)
        print(f"Downloading {FONT_URL} ...")
        urllib.request.urlretrieve(FONT_URL, var_ttf)

        print("Instantiating static wght=900 (Black) ...")
        var_font = load_font(str(var_ttf), Options())
        instantiateVariableFont(var_font, {"wght": 900}, inplace=True)
        var_font.save(str(static_ttf))
        var_font.close()

        # 기존 생성 woff2 정리
        for old in OUT_DIR.glob("admiral-display-*.woff2"):
            old.unlink()

        core_cps = sorted(set(list(range(0x0020, 0x007F)) + [ord(c) for c in CORE_EXTRA_TEXT]))
        core_set = set(core_cps)
        ko_cps = [cp for cp in ks_x_1001_hangul() if cp not in core_set]

        css_blocks: list[str] = [
            "/* Noto Serif KR Black (900) 부분 글꼴 — SIL Open Font License 1.1 (./NotoSerifKR-OFL.txt)",
            "   생성: build-display-font.py (코어 표제·영문 1조각 + KS X 1001 상용 한글 2,350자 unicode-range 분할).",
            "   디자인 규약(--weight-bold: 700)에 맞춰 900 웨이트 글리프를 font-weight: 700으로 등록한다. */",
            "",
        ]

        total_bytes = 0
        core_file = "admiral-display-core.woff2"
        core_size = subset_to_woff2(static_ttf, core_cps, OUT_DIR / core_file)
        total_bytes += core_size
        print(f"  {core_file}: {core_size:,} bytes ({len(core_cps)} chars)")
        css_blocks.append(
            "@font-face {\n"
            '  font-family: "Admiral Display";\n'
            "  font-style: normal;\n"
            "  font-weight: 700;\n"
            "  font-display: swap;\n"
            f'  src: url("./{core_file}") format("woff2");\n'
            f"  unicode-range: {format_unicode_range(core_cps)};\n"
            "}"
        )

        chunk_size = (len(ko_cps) + NUM_KO_CHUNKS - 1) // NUM_KO_CHUNKS
        for idx in range(NUM_KO_CHUNKS):
            part = ko_cps[idx * chunk_size : (idx + 1) * chunk_size]
            if not part:
                continue
            fname = f"admiral-display-ko-{idx + 1:02d}.woff2"
            sz = subset_to_woff2(static_ttf, part, OUT_DIR / fname)
            total_bytes += sz
            print(f"  {fname}: {sz:,} bytes ({len(part)} chars)")
            css_blocks.append(
                "@font-face {\n"
                '  font-family: "Admiral Display";\n'
                "  font-style: normal;\n"
                "  font-weight: 700;\n"
                "  font-display: swap;\n"
                f'  src: url("./{fname}") format("woff2");\n'
                f"  unicode-range: {format_unicode_range(part)};\n"
                "}"
            )

        (OUT_DIR / "display-font.css").write_text("\n\n".join(css_blocks) + "\n", encoding="utf-8")
        print(f"Total woff2 size: {total_bytes:,} bytes ({total_bytes / 1024:.1f} KiB)")


if __name__ == "__main__":
    main()

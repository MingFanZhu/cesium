import * as C from "/Build/CesiumUnminified/index.js";

// Each sign has a corresponding physical light at its shopfront.
export const shops = [
  ["银星影院", "SILVER SCREEN", "#ff765e"],
  ["海风唱片", "HARBOR RECORDS", "#36cfc7"],
  ["東方旅館", "ORIENT HOTEL", "#f3ba64"],
  ["林记面家", "NOODLE HOUSE", "#e36347"],
  ["月台书店", "PLATFORM BOOKS", "#8dbce2"],
  ["青鸟咖啡", "BLUEBIRD COFFEE", "#86d5b5"],
  ["长乐冰室", "ICE PARLOUR", "#ee97b4"],
  ["南桥茶庄", "NANQIAO TEA", "#c5bf76"],
  ["拾光照相", "PHOTO STUDIO", "#a9b5ff"],
  ["金海酒楼", "GOLDEN HARBOR", "#fa9d59"],
  ["海街花店", "FLOWER MARKET", "#e3a096"],
  ["北岸百货", "NORTH SHORE", "#7bd1ce"],
];

export function random(seed) {
  let value = seed >>> 0;
  return () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return value / 4294967296;
  };
}

function canvas(w, h) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

function fill(ctx, color, x, y, w, h) {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
}

function gradient(ctx, x, y, w, h, top, bottom) {
  const g = ctx.createLinearGradient(x, y, x, y + h);
  g.addColorStop(0, top);
  g.addColorStop(1, bottom);
  fill(ctx, g, x, y, w, h);
}

function grain(ctx, rand, w, h, count, alpha = 0.1) {
  for (let i = 0; i < count; ++i) {
    fill(
      ctx,
      rand() > 0.5 ? `rgba(255,255,255,${alpha})` : `rgba(0,0,0,${alpha})`,
      rand() * w,
      rand() * h,
      1 + rand() * 2,
      1,
    );
  }
}

function facade(a, e, index) {
  const r = random(7021 + index * 967);
  const stone = [
    "#9a9487",
    "#86776f",
    "#687b83",
    "#72838a",
    "#b3a28c",
    "#8c9690",
    "#80665f",
    "#748396",
  ][index];
  fill(a, stone, 0, 0, 192, 192);
  const glass = index % 4 === 2;
  const rows = 4,
    cols = glass ? 6 : 4;
  for (let j = 0; j < rows; ++j) {
    const y = j * 48;
    fill(a, "#535a59", 0, y, 192, 2);
    if (!glass) {
      fill(a, "#b5aca0", 0, y + 2, 192, 2);
      for (let k = 0; k < 12; ++k) {
        fill(
          a,
          "rgba(0,0,0,0.10)",
          (k * 18 + (j % 2) * 9) % 192,
          y + 29,
          1,
          17,
        );
      }
    }
    for (let i = 0; i < cols; ++i) {
      const cw = 192 / cols,
        x = i * cw + (glass ? 1 : 6),
        wy = y + (glass ? 3 : 8);
      const w = cw - (glass ? 2 : 12),
        h = glass ? 43 : 29;
      const lit = r() < (glass ? 0.29 : 0.43);
      fill(a, "#383d40", x - 2, wy - 2, w + 4, h + 5);
      const palette = r();
      const lamp =
        palette < 0.58 ? "#deac79" : palette < 0.76 ? "#acc3c3" : "#dcbe99";
      gradient(
        a,
        x,
        wy,
        w,
        h,
        lit ? lamp : "#526473",
        lit ? "#534b49" : "#1f313e",
      );
      if (lit) {
        gradient(e, x, wy, w, h, lamp, palette < 0.5 ? "#8d5b39" : "#586568");
        const curtain = Math.floor(r() * w * 0.5);
        fill(a, "#6a655c", x + w - curtain, wy, curtain, h);
        fill(e, "#332f2e", x + w - curtain, wy, curtain, h);
        if (r() > 0.48) {
          const blind = 3 + Math.floor(r() * 9);
          fill(a, "#a6957e", x, wy, w, blind);
          fill(e, "#58493a", x, wy, w, blind);
          for (let by = 1; by < blind; by += 3) {
            fill(a, "#685e57", x, wy + by, w, 1);
          }
        }
        const furnishings = 2 + Math.floor(r() * 6);
        fill(e, "#332e30", x + 1, wy + h - furnishings, w * 0.34, furnishings);
      }
      const mullion = x + Math.floor(w * 0.53);
      fill(a, "#38464b", mullion, wy, 2, h);
      fill(e, "#080c10", mullion, wy, 2, h);
      if (!glass) {
        fill(a, "#bab2a3", x - 3, wy + h + 2, w + 6, 2);
        if (index % 3 === 0 && (i + j) % 3 === 0) {
          fill(a, "#69716f", x + w - 7, wy + h + 5, 11, 6);
          fill(a, "#343c3b", x + w - 6, wy + h + 7, 8, 1);
        }
      }
    }
  }
  grain(a, r, 192, 192, 1600, 0.06);
}

function shopfront(a, e, index) {
  const r = random(1209 + index * 151);
  fill(a, "#4c4a45", 0, 0, 192, 80);
  for (let i = 0; i < 5; ++i) {
    const x = i * 38 + 3,
      y = 9,
      w = 34,
      h = 62;
    const warm = index % 5 !== 1;
    gradient(a, x, y, w, h, warm ? "#d0a37a" : "#8dbaad", "#4a5758");
    gradient(
      e,
      x,
      y,
      w,
      h,
      warm ? "#a37a52" : "#638e85",
      warm ? "#503b31" : "#304e4c",
    );
    for (let shelf = 0; shelf < 2; ++shelf) {
      const sy = 36 + shelf * 17;
      for (let j = 0; j < 6; ++j) {
        const bh = 4 + r() * 8;
        const tint = ["#ab7860", "#787e72", "#8f6c56", "#737681", "#a48e64"][
          Math.floor(r() * 5)
        ];
        fill(a, tint, x + 2 + j * 5, sy - bh, 3, bh);
        fill(e, "#4a403c", x + 2 + j * 5, sy - bh, 3, bh);
      }
      fill(a, "#49423d", x, sy, w, 2);
      fill(e, "#252929", x, sy, w, 2);
    }
    fill(e, "#e2bf88", x + 2, y + 1, w - 4, 2);
    fill(a, "#535c60", x + 1, y + 10, w - 2, 2);
    fill(e, "#212930", x + 1, y + 10, w - 2, 2);
    if (i === 2) {
      fill(a, "#262e33", x + 16, y, 2, h);
      fill(e, "#10171b", x + 16, y, 2, h);
      fill(a, "#dcd0aa", x + 21, y + 35, 1, 9);
    }
  }
  fill(a, "#898b87", 0, 72, 192, 4);
}

function sign(a, e, index, vertical) {
  const [name, english, color] = shops[index],
    w = vertical ? 64 : 240,
    h = vertical ? 168 : 64;
  fill(a, index % 3 === 0 ? "#4c393d" : "#263b40", 0, 0, w, h);
  for (const [ctx, emissive] of [
    [a, false],
    [e, true],
  ]) {
    ctx.strokeStyle = emissive ? color : "#978878";
    ctx.lineWidth = vertical ? 1.2 : 1;
    ctx.strokeRect(3, 3, w - 6, h - 6);
    ctx.textAlign = "center";
    ctx.fillStyle = color;
    ctx.shadowBlur = emissive ? 3 : 0;
    ctx.shadowColor = color;
    if (vertical) {
      ctx.font = 'bold 31px "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
      [...name].forEach((c, i) => ctx.fillText(c, 32, 39 + i * 36, 49));
    } else {
      ctx.font = 'bold 33px "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
      ctx.fillText(name, w / 2, 39, w - 15);
      ctx.shadowBlur = 0;
      ctx.font = "bold 10px Arial, sans-serif";
      ctx.fillText(english, w / 2, 54, w - 18);
    }
    ctx.shadowBlur = 0;
  }
}

export function createAtlas(context) {
  const width = 2048,
    height = 1024,
    pad = 4;
  const sheet = canvas(width, height * 2),
    dest = sheet.getContext("2d");
  const cells = {};
  let x = 0,
    y = 0,
    row = 0;
  function cell(name, w, h, paint) {
    if (x + w + 2 * pad > width) {
      x = 0;
      y += row;
      row = 0;
    }
    if (y + h + 2 * pad > height) {
      throw new Error("City material atlas is full");
    }
    const albedo = canvas(w, h),
      emission = canvas(w, h);
    const a = albedo.getContext("2d"),
      e = emission.getContext("2d");
    fill(e, "#000", 0, 0, w, h);
    paint(a, e);
    const cx = x + pad,
      cy = y + pad;
    for (const [image, sy] of [
      [albedo, cy],
      [emission, cy + height],
    ]) {
      dest.drawImage(image, cx, sy);
      dest.drawImage(image, 0, 0, w, 1, cx, sy - pad, w, pad);
      dest.drawImage(image, 0, h - 1, w, 1, cx, sy + h, w, pad);
      dest.drawImage(image, 0, 0, 1, h, cx - pad, sy, pad, h);
      dest.drawImage(image, w - 1, 0, 1, h, cx + w, sy, pad, h);
    }
    cells[name] = [
      (cx + 0.5) / width,
      1 - (cy + h - 0.5) / height,
      (cx + w - 0.5) / width,
      1 - (cy + 0.5) / height,
    ];
    x += w + 2 * pad;
    row = Math.max(row, h + 2 * pad);
  }
  for (let i = 0; i < 8; ++i) {
    cell(`facade${i}`, 192, 192, (a, e) => facade(a, e, i));
  }
  for (let i = 0; i < shops.length; ++i) {
    cell(`blade${i}`, 64, 168, (a, e) => sign(a, e, i, true));
  }
  for (let i = 0; i < shops.length; ++i) {
    cell(`store${i}`, 192, 80, (a, e) => shopfront(a, e, i));
  }
  for (let i = 0; i < shops.length; ++i) {
    cell(`sign${i}`, 240, 64, (a, e) => sign(a, e, i, false));
  }
  cell("paving", 128, 128, (a) => {
    fill(a, "#9c978b", 0, 0, 128, 128);
    for (let j = 0; j < 8; ++j) {
      fill(a, "#6d706b", 0, j * 16, 128, 1.4);
      for (let i = 0; i < 4; ++i) {
        fill(a, "#74756f", i * 32 + (j % 2) * 16, j * 16, 1.3, 16);
      }
    }
    grain(a, random(1), 128, 128, 3200);
  });
  cell("asphalt", 192, 192, (a) => {
    fill(a, "#76787a", 0, 0, 192, 192);
    grain(a, random(37), 192, 192, 10500, 0.085);
    for (let i = 0; i < 3; ++i) {
      a.strokeStyle = "rgba(37,40,44,0.17)";
      a.lineWidth = 0.6;
      a.beginPath();
      a.moveTo(i * 77, 16);
      a.lineTo(i * 77 + 11, 67);
      a.lineTo(i * 77 - 8, 91);
      a.stroke();
    }
  });
  cell("roof", 96, 96, (a) => {
    fill(a, "#65696b", 0, 0, 96, 96);
    for (let i = 0; i < 96; i += 16) {
      fill(a, "#4b5255", i, 0, 1, 96);
    }
    grain(a, random(21), 96, 96, 750);
  });
  cell("vent", 64, 64, (a) => {
    fill(a, "#7d817e", 0, 0, 64, 64);
    for (let i = 5; i < 62; i += 5) {
      fill(a, "#3f484d", 4, i, 56, 2);
    }
  });
  cell("sky", 128, 192, (a, e) => {
    fill(a, "#000", 0, 0, 128, 192);
    gradient(e, 0, 0, 128, 192, "#14182a", "#58516a");
  });
  cell("zenith", 12, 12, (a, e) => {
    fill(a, "#000", 0, 0, 12, 12);
    fill(e, "#14182a", 0, 0, 12, 12);
  });
  cell("marquee", 220, 64, (a, e) => {
    for (const [ctx, bg, ink] of [
      [a, "#ccad80", "#252f36"],
      [e, "#ad8256", "#080b10"],
    ]) {
      fill(ctx, bg, 0, 0, 220, 64);
      ctx.textAlign = "center";
      ctx.fillStyle = ink;
      ctx.font = 'bold 22px "Microsoft YaHei", sans-serif';
      ctx.fillText("今 夜 放 映", 110, 29);
      ctx.font = "bold 13px Arial, sans-serif";
      ctx.fillText("M I D N I G H T    E X P R E S S", 110, 51);
      fill(ctx, ink, 0, 4, 220, 1);
      fill(ctx, ink, 0, 59, 220, 1);
    }
  });
  const colors = {
    trim: "#969da2",
    dark: "#39454d",
    metal: "#69757e",
    curb: "#c0bcb0",
    deck: "#959284",
    paint: "#d8d7c5",
    yellow: "#c4944e",
    glass: "#435b68",
    bark: "#75645b",
    leaves: "#4e624c",
    leafTips: "#617858",
    leafShade: "#3d5948",
    bronze: "#93765d",
    stone: "#c1ab92",
    carGlass: "#3d5363",
    taxi: "#bf894d",
    car: "#72848d",
    redCar: "#80575b",
    outer: "#454d55",
  };
  for (const [name, color] of Object.entries(colors)) {
    cell(name, 12, 12, (a) => fill(a, color, 0, 0, 12, 12));
  }
  for (const [name, color] of Object.entries({
    warm: "#ffd8a2",
    white: "#d2ebf1",
    red: "#ff6f54",
    mint: "#55d8bd",
    rose: "#ff8da9",
  })) {
    cell(name, 12, 12, (a, e) => {
      fill(a, color, 0, 0, 12, 12);
      fill(e, color, 0, 0, 12, 12);
    });
  }
  const texture = new C.Texture({
    context,
    source: sheet,
    sampler: new C.Sampler({
      minificationFilter: C.TextureMinificationFilter.LINEAR_MIPMAP_LINEAR,
      maximumAnisotropy: Math.max(
        1,
        Math.min(4, C.ContextLimits.maximumTextureFilterAnisotropy),
      ),
    }),
  });
  texture.generateMipmap();
  const material = new C.Material({
    translucent: false,
    fabric: {
      type: "SceneGISCityNightAtlas",
      uniforms: { sheet: C.Material.DefaultImageId },
      source: `czm_material czm_getMaterial(czm_materialInput inputMaterial) {
        czm_material m = czm_getDefaultMaterial(inputMaterial);
        vec2 uv = vec2(inputMaterial.st.x, inputMaterial.st.y * 0.5);
        vec3 base = texture(sheet, uv + vec2(0.0, 0.5)).rgb;
        vec3 glow = texture(sheet, uv).rgb;
        m.diffuse = pow(base, vec3(2.2)) * vec3(0.42, 0.48, 0.58);
        m.emission = pow(glow, vec3(2.2)) * 2.0;
        m.specular = 0.04; m.shininess = 22.0; m.alpha = 1.0;
        return m;
      }`,
    },
  });
  material.uniforms.sheet = texture;
  // Adopt the texture now, even if the page is closed before its first draw.
  material.update(context);
  return { cells, material };
}

type Season = "spring" | "summer" | "autumn" | "winter";
type Extra = "night:dew" | "weather:sakura" | "weather:rain" | "weather:snow";

function recipe(season: Season, count: number, extra?: Extra) {
  const items = [{ id: `season:${season}`, count }];
  if (extra) items.push({ id: extra, count: 1 });
  return items;
}

export const WORLD_SEASON_RECIPES: Readonly<Record<string, readonly { id: string; count: number }[]>> = {
  "spring-tulip": recipe("spring", 2),
  "spring-butterfly": recipe("spring", 2, "weather:sakura"),
  "spring-peas": recipe("spring", 1),
  "spring-watering-can": recipe("spring", 2, "weather:rain"),
  "spring-lily": recipe("spring", 1),
  "spring-waltz": recipe("spring", 3, "night:dew"),

  "summer-shades": recipe("summer", 2),
  "summer-lemon": recipe("summer", 1),
  "summer-pineapple": recipe("summer", 3, "weather:rain"),
  "summer-ice-pop": recipe("summer", 1, "weather:snow"),
  "summer-sun": recipe("summer", 3),
  "summer-melon": recipe("summer", 1),

  "autumn-persimmon": recipe("autumn", 1),
  "autumn-owl": recipe("autumn", 2, "night:dew"),
  "autumn-kite": recipe("autumn", 3, "weather:sakura"),
  "autumn-songpyeon": recipe("autumn", 1),
  "autumn-wheat": recipe("autumn", 3, "night:dew"),
  "autumn-ginkgo": recipe("autumn", 2),

  "winter-cottage": recipe("winter", 3, "weather:snow"),
  "winter-candy": recipe("winter", 2),
  "winter-mittens": recipe("winter", 1),
  "winter-gift": recipe("winter", 2, "weather:sakura"),
  "winter-sugar": recipe("winter", 3, "night:dew"),
  "winter-paws": recipe("winter", 1),
};

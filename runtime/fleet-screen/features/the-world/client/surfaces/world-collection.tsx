import type { ConsoleLocale } from "@fleet-console/i18n";

import type { CollectionActions, CollectionPage } from "./books/collection-parts.js";
import { WorldCraftPage } from "./books/craft-page.js";
import { WorldPropsPage } from "./books/props-page.js";
import "./world-collection.css";

export type { CollectionActions, CollectionPage } from "./books/collection-parts.js";

/** 항해 수첩이 새 창으로 바뀌면 두 화면을 바로 부르고 이 파일을 지운다. */
export function WorldCollection({ page, changePage, ...props }: CollectionActions & {
  readonly locale: ConsoleLocale | undefined;
  readonly page: CollectionPage;
  readonly changePage: (page: CollectionPage | "stamps" | "fish", propId?: string) => void;
}) {
  return page === "catalog" ? <WorldPropsPage {...props} changePage={changePage} /> : <WorldCraftPage {...props} />;
}

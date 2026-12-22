/** Admin navigation has top-level pages and groups with one level of page links. */
export interface SidebarPage {
  path: string;
  meta: { title: string; icon?: string; linkUrl?: string };
  children?: SidebarPage[];
}

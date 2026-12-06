/** What the front's code imports as "emdash/ui": the front's own renderers. */
export { default as Image } from "./Image.astro";
export { default as PortableText } from "./PortableText.astro";
export { default as Blocks } from "./Blocks.astro";
export { default as EmDashHead } from "./Head.astro";
export { default as EmDashBodyStart } from "./Nothing.astro";
export { default as EmDashBodyEnd } from "./Nothing.astro";

export interface BlockValue { _type: string; _version?: number; _key: string }
export interface BlockComponentProps<T extends BlockValue = BlockValue> { value: T; index: number; blockKey: string }
export type BlockComponents<T extends BlockValue> = { [Type in T["_type"]]: (props: BlockComponentProps<Extract<T, { _type: Type }>>) => unknown };
export function defineBlockComponents<T extends BlockValue>(components: BlockComponents<T>): BlockComponents<T> {
	return components;
}

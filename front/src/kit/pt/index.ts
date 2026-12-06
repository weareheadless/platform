// Copied from EmDash 1.7.0; the front's own copy, it does not change with the engine.
import Block from "./Block.astro";
import BlockquoteGroup from "./BlockquoteGroup.astro";
import Break from "./Break.astro";
import Button from "./Button.astro";
import Buttons from "./Buttons.astro";
import Code from "./Code.astro";
import Columns from "./Columns.astro";
import Cover from "./Cover.astro";
import Embed from "./Embed.astro";
import File from "./File.astro";
import Gallery from "./Gallery.astro";
import HtmlBlock from "./HtmlBlock.astro";
import Iframe from "./Iframe.astro";
import Image from "./Image.astro";
import OrderedList from "./OrderedList.astro";
import Pullquote from "./Pullquote.astro";
import Table from "./Table.astro";
import Video from "./Video.astro";
import { emdashMarkComponents } from "./marks";

export const emdashComponents = {
  block: Block,
  list: { number: OrderedList },
  type: { blockquoteGroup: BlockquoteGroup, image: Image, code: Code, embed: Embed, gallery: Gallery, columns: Columns, break: Break, htmlBlock: HtmlBlock, iframe: Iframe, video: Video, table: Table, button: Button, buttons: Buttons, cover: Cover, file: File, pullquote: Pullquote },
  mark: emdashMarkComponents,
};

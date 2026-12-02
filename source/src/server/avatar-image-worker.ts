import png from "@jsquash/png/codec/pkg/squoosh_png_bg.wasm?module";
import jpeg from "@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm?module";
import webp from "@jsquash/webp/codec/dec/webp_dec.wasm?module";
import { createWorkerImageProcessor } from "./avatar-codec";

export const avatarDecoderAvailable = true;
export const prepareAvatarImage = createWorkerImageProcessor({ png, jpeg, webp });

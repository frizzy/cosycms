// qrcode-generator ships an `export =` declaration, which this project's verbatimModuleSyntax settings
// won't default-import, while its real ESM build does have a default export. Bridge the two here so the
// Security page can just import a plainly-typed factory.
import * as ns from "qrcode-generator";

const qrcode = (ns as unknown as { default: typeof ns }).default;
export default qrcode;
import Image from "next/image";

export function BrandMark({ size = 40 }: { size?: number }) {
  return (
    <Image
      className="brand-mark"
      src="/icon.svg"
      width={size}
      height={size}
      alt=""
      unoptimized
      draggable={false}
    />
  );
}

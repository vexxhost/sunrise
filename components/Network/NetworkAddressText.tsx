import { Fragment } from "react";

export function NetworkAddressText({ value }: { value: string }) {
  return (
    <code className="text-xs wrap-anywhere">
      {value.split(/(?<=:)(?!:)|(?=\/)/).map((part, index) => (
        <Fragment key={index}>
          {index > 0 && <wbr />}
          {part}
        </Fragment>
      ))}
    </code>
  );
}

export { couldBeUnconfirmedOpenStackWrite as couldBeUnconfirmedNovaWrite } from "@/lib/mutations";

export const unconfirmedNovaRebuildMessage =
  "Nova did not confirm the rebuild request. Check instance Activity before submitting it again.";

export const unconfirmedNovaResizeMessage =
  "Nova did not confirm this resize action. Check instance Activity before trying again.";

export const unconfirmedNovaInterfaceAttachmentMessage =
  "Nova did not confirm the attachment request. Check the instance interfaces before submitting it again.";

export const unconfirmedNovaIdentityMessage =
  "Nova did not confirm the save. Reload the current instance details before editing again.";

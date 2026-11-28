import { InvalidProtectedData, record } from "@sortsys/zerotrust/sortsys";
import { projectNumberFromId } from "../invoiceNumbering";
import { addressText } from "./addressBook";
import { projectModuleArea, projectModuleDecoder } from "./projectScope";
import { defineDataModel } from "./runtime/model";

const FORMAT = "sortsys-delivery-project-label-v1";

export function deliveryProjectLabelCollection(projectId: string) {
  const area = projectModuleArea(
    projectId,
    "delivery-project-label",
    "master-data",
  );
  return { ...area, prefix: area.scope };
}

export function deliveryProjectLabelValue(title: unknown) {
  return { format: FORMAT, title: addressText(title, true, 127)! };
}

export const DELIVERY_PROJECT_LABEL_MODEL = defineDataModel({
  name: "delivery-project-label",
  decode: projectModuleDecoder(deliveryProjectLabelCollection, deliveryProjectLabel),
});

export function deliveryProjectLabel(input: unknown, object: string, projectId: string) {
  const value = record(input, ["format", "title"]);
  if (
    object !== deliveryProjectLabelCollection(projectId).prefix ||
    value.format !== FORMAT
  ) {
    throw new InvalidProtectedData();
  }

  return deliveryProjectLabelValue(value.title);
}

export function deliveryProjectLabelRequest(projectId: string) {
  return {
    model: DELIVERY_PROJECT_LABEL_MODEL,
    area: deliveryProjectLabelCollection(projectId),
  };
}

export function deliveryProjectOption(projectId: string, title: string) {
  return { id: projectId, number: projectNumberFromId(projectId), title };
}

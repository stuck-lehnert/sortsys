import { expect, test } from "bun:test";
import { InvalidProtectedData } from "@sortsys/zerotrust/sortsys";
import {
  DELIVERY_PROJECT_LABEL_MODEL,
  deliveryProjectLabelCollection,
  deliveryProjectLabelValue,
  deliveryProjectOption,
} from "./deliveryProjectLabel";
import { projectCollection } from "./projectData";

test("a delivery project option exposes only the number and title with its selection ID", () => {
  const area = deliveryProjectLabelCollection("v");
  const label = deliveryProjectLabelValue("Lagerhalle");
  const opened = DELIVERY_PROJECT_LABEL_MODEL.decode(label, area.prefix, area);

  expect(deliveryProjectOption("v", opened.title)).toEqual({
    id: "v",
    number: "00000031",
    title: "Lagerhalle",
  });
});

test("delivery project labels reject other project fields and mismatched bindings", () => {
  const area = deliveryProjectLabelCollection("2");
  const label = deliveryProjectLabelValue("Lagerhalle");

  expect(() => DELIVERY_PROJECT_LABEL_MODEL.decode(
    { ...label, address: "Privater Standort" }, area.prefix, area,
  )).toThrow(InvalidProtectedData);
  expect(() => DELIVERY_PROJECT_LABEL_MODEL.decode(
    label, deliveryProjectLabelCollection("3").prefix, area,
  )).toThrow(InvalidProtectedData);
  expect(() => DELIVERY_PROJECT_LABEL_MODEL.decode(
    label, area.prefix, projectCollection("2"),
  )).toThrow(InvalidProtectedData);
});

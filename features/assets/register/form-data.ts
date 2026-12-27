import "server-only";
import { listCategories, listDepartmentsBasic, listModels, listSimple, type AssetDetail } from "@/lib/db/repositories/assets.repository";
import type { AssetFormOptions } from "@/features/assets/register/AssetForm";

// v1.128.0: the pickers of the registration form (masters) and an asset's
// current values as the form's text fields.
export async function assetFormOptions(): Promise<AssetFormOptions> {
  const [categories, brands, models, vendors, locations, departments] = await Promise.all([listCategories(), listSimple("asset_brands"), listModels(), listSimple("asset_vendors"), listSimple("asset_locations"), listDepartmentsBasic()]);
  return {
    categories: categories.map((category) => ({ id: category.id, name: category.name, active: category.active, isAccessory: category.isAccessory, specFields: category.specFields })),
    brands,
    models: models.map((model) => ({ id: model.id, name: model.name, active: model.active, brandId: model.brandId, categoryId: model.categoryId })),
    vendors,
    locations,
    departments,
  };
}

const s = (value: string | number | null | undefined): string => (value === null || value === undefined ? "" : String(value));

// The asset (already redacted for the viewer) as form values: withheld fields stay blank.
export function assetFormValues(asset: AssetDetail): Record<string, string> {
  return {
    categoryId: s(asset.categoryId),
    name: asset.name,
    description: s(asset.description),
    brandId: s(asset.brandId),
    modelId: s(asset.modelId),
    serialNo: s(asset.serialNo),
    partNo: s(asset.partNo),
    parentAssetTag: s(asset.parentAssetTag),
    condition: asset.condition,
    hostname: s(asset.hostname),
    macAddress: s(asset.macAddress),
    ipAddress: s(asset.ipAddress),
    operatingSystem: s(asset.operatingSystem),
    vendorId: s(asset.vendorId),
    poNumber: s(asset.poNumber),
    invoiceNo: s(asset.invoiceNo),
    invoiceDate: s(asset.invoiceDate),
    purchaseDate: s(asset.purchaseDate),
    purchaseCost: s(asset.purchaseCost),
    capitalizedCost: s(asset.capitalizedCost),
    warrantyStart: s(asset.warrantyStart),
    warrantyEnd: s(asset.warrantyEnd),
    warrantyTerms: s(asset.warrantyTerms),
    locationId: s(asset.locationId),
    departmentId: s(asset.departmentId),
    depMethod: s(asset.depMethod),
    usefulLifeMonths: s(asset.usefulLifeMonths),
    wdvRatePercent: s(asset.wdvRatePercent),
    residualValue: s(asset.residualValue),
    proRata: s(asset.proRata),
    depStartDate: s(asset.depStartDate),
    openingAccumulatedDep: s(asset.openingAccumulatedDep),
    openingAsOf: s(asset.openingAsOf),
    notes: s(asset.notes),
    initialStatus: "RECEIVED",
  };
}

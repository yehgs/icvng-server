/**
 * middleware/catalogueAccess.js
 *
 * Who may use the product catalogue / brochure generator:
 *   SALES, SALES_MANAGER, MANAGER, IT, DIRECTOR.
 * Capability itself is the `catalogue.download` permission (requirePermission);
 * this adds the sub-role gate.
 *
 * Country-scoped (foreign / assigned-country) SALES, SALES_MANAGER and MANAGER
 * accounts MAY operate the catalogue for THEIR OWN country — the controller
 * locks country/language/currency to that market (catalogueService), so there
 * is no cross-country leak. Any other country-scoped sub-role is still refused.
 * Must run after countryScope.
 */
export const CATALOGUE_ROLES = ["SALES", "SALES_MANAGER", "MANAGER", "IT", "DIRECTOR"];
/** Roles scoped to one country that may still operate the catalogue (own market only). */
export const SCOPED_CATALOGUE_ROLES = ["SALES", "SALES_MANAGER", "MANAGER"];
/** Roles that may pick ANY sales person as the named contact. SALES is locked to themself. */
export const CONTACT_SELECTOR_ROLES = ["SALES_MANAGER", "MANAGER", "IT", "DIRECTOR"];

export function catalogueAccess(req, res, next) {
  const sub = req.user?.subRole;
  if (!CATALOGUE_ROLES.includes(sub)) {
    return res.status(403).json({ message: "Catalogue access denied for your role", error: true, success: false });
  }
  if (req.countryScope && !SCOPED_CATALOGUE_ROLES.includes(sub)) {
    return res.status(403).json({
      message: "Your role cannot print the catalogue for a foreign country",
      error: true,
      success: false,
    });
  }
  next();
}
export default catalogueAccess;

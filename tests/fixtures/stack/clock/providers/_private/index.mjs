// A folder whose name is not a provider's (it starts with an underscore): companions.mjs must
// never import it. Importing it fails the recette.
throw new Error("a folder that is not a provider's was imported");

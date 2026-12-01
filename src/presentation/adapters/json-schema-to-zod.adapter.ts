import { z } from "zod";
import type { McpToolInputSchema } from "../../domain/models/mcp-tool.model";

/**
 * @description JSON Schema 2020-12 property definition subset used by domain MCP tool schemas.
 */
export interface JsonSchemaPropertyDefinition {
  /**
   * @description JSON Schema primitive or container type descriptor.
   */
  "type"?: "string" | "number" | "integer" | "boolean" | "array" | "object";

  /**
   * @description Optional list of allowed literal string values.
   */
  "enum"?: readonly string[];

  /**
   * @description Optional default value applied when the property is omitted.
   */
  "default"?: unknown;

  /**
   * @description Optional human-readable description surfaced to LLM clients.
   */
  "description"?: string;

  /**
   * @description Optional element schema when the property type is 'array'.
   */
  "items"?: JsonSchemaPropertyDefinition;

  /**
   * @description Optional nested property schemas when the property type is 'object'.
   */
  "properties"?: Record<string, JsonSchemaPropertyDefinition>;

  /**
   * @description Optional list of required nested property names when the property type is 'object'.
   */
  "required"?: readonly string[];

  /**
   * @description Controls whether unlisted properties are allowed on nested object schemas.
   */
  "additionalProperties"?: boolean | JsonSchemaPropertyDefinition;

  /**
   * @description Optional custom HTTP parameter header suffix (`Mcp-Param-{Name}`) preserved in JSON Schema `2020-12` metadata.
   */
  "x-mcp-header"?: string;
}

/**
 * @description Converts a single JSON Schema 2020-12 property definition into a Zod schema instance.
 * Preserves integer constraints, enum constraints, nested object properties, descriptions, default values, and optionality.
 * @param propertyDefinition JSON Schema definition for a single property or array element.
 * @param isRequired Whether the property is listed in the parent schema's required array.
 * @returns Configured Zod schema matching the property constraints.
 */
function convertPropertyToZodSchema(propertyDefinition: JsonSchemaPropertyDefinition, isRequired: boolean): z.ZodType {
  let baseSchema: z.ZodType;

  switch (propertyDefinition.type) {
    case "string": {
      if (propertyDefinition.enum && propertyDefinition.enum.length > 0) {
        const [firstEnumValue, ...remainingEnumValues] = propertyDefinition.enum;
        const enumSchema = z.enum([firstEnumValue, ...remainingEnumValues]);
        baseSchema = typeof propertyDefinition.default === "string" && !isRequired ? enumSchema.default(propertyDefinition.default) : enumSchema;
      } else {
        const stringSchema = z.string();
        baseSchema = typeof propertyDefinition.default === "string" && !isRequired ? stringSchema.default(propertyDefinition.default) : stringSchema;
      }
      break;
    }

    case "number": {
      const numberSchema = z.number();
      baseSchema = typeof propertyDefinition.default === "number" && !isRequired ? numberSchema.default(propertyDefinition.default) : numberSchema;
      break;
    }

    case "integer": {
      const integerSchema = z.number().int();
      baseSchema = typeof propertyDefinition.default === "number" && Number.isInteger(propertyDefinition.default) && !isRequired ? integerSchema.default(propertyDefinition.default) : integerSchema;
      break;
    }

    case "boolean": {
      const booleanSchema = z.boolean();
      baseSchema = typeof propertyDefinition.default === "boolean" && !isRequired ? booleanSchema.default(propertyDefinition.default) : booleanSchema;
      break;
    }

    case "array": {
      const elementSchema = propertyDefinition.items ? convertPropertyToZodSchema(propertyDefinition.items, true) : z.unknown();
      const arraySchema = z.array(elementSchema);
      baseSchema = Array.isArray(propertyDefinition.default) && !isRequired ? arraySchema.default(propertyDefinition.default) : arraySchema;
      break;
    }

    case "object": {
      let objectSchema: z.ZodType;
      if (propertyDefinition.properties) {
        const nestedRequiredFieldNames = new Set(propertyDefinition.required ?? []);
        const nestedShape: Record<string, z.ZodType> = {};
        for (const [nestedPropertyName, nestedPropertyDefinition] of Object.entries(propertyDefinition.properties)) {
          nestedShape[nestedPropertyName] = convertPropertyToZodSchema(nestedPropertyDefinition, nestedRequiredFieldNames.has(nestedPropertyName));
        }
        if (propertyDefinition.additionalProperties === false) {
          objectSchema = z.strictObject(nestedShape);
        } else if (propertyDefinition.additionalProperties === true) {
          objectSchema = z.looseObject(nestedShape);
        } else if (propertyDefinition.additionalProperties && typeof propertyDefinition.additionalProperties === "object") {
          objectSchema = z.object(nestedShape).catchall(convertPropertyToZodSchema(propertyDefinition.additionalProperties, true));
        } else {
          objectSchema = z.object(nestedShape);
        }
      } else if (propertyDefinition.additionalProperties === false) {
        objectSchema = z.strictObject({});
      } else if (propertyDefinition.additionalProperties && typeof propertyDefinition.additionalProperties === "object") {
        objectSchema = z.record(z.string(), convertPropertyToZodSchema(propertyDefinition.additionalProperties, true));
      } else {
        // Keep open dictionary schemas (such as `wit_work_item_write.fields`) accepting arbitrary key-value pairs.
        objectSchema = z.record(z.string(), z.unknown());
      }

      baseSchema =
        typeof propertyDefinition.default === "object" && propertyDefinition.default !== null && !Array.isArray(propertyDefinition.default) && !isRequired
          ? objectSchema.default(propertyDefinition.default as Record<string, unknown>)
          : objectSchema;
      break;
    }

    default: {
      baseSchema = z.unknown();
      break;
    }
  }

  if (propertyDefinition.description) {
    baseSchema = baseSchema.describe(propertyDefinition.description);
  }

  if (propertyDefinition["x-mcp-header"]) {
    baseSchema = baseSchema.meta({ "x-mcp-header": propertyDefinition["x-mcp-header"] });
  }

  if (!isRequired && propertyDefinition.default === undefined) {
    return baseSchema.optional();
  }

  return baseSchema;
}

/**
 * @description Converts a domain-level MCP tool JSON Schema 2020-12 contract into a Zod object schema
 * compatible with `@modelcontextprotocol/server`'s `StandardSchemaWithJSON` interface.
 * @param inputSchema Domain MCP tool input schema conforming to JSON Schema 2020-12.
 * @returns Zod object schema representing all tool properties, required constraints, and `additionalProperties` strictness.
 */
export function convertInputSchemaToZodObject(inputSchema: McpToolInputSchema): z.ZodObject<Record<string, z.ZodType>, z.core.$ZodObjectConfig> {
  const requiredFieldNames = new Set(inputSchema.required ?? []);
  const zodShape: Record<string, z.ZodType> = {};

  for (const [propertyName, rawPropertyDefinition] of Object.entries(inputSchema.properties)) {
    const propertyDefinition = (rawPropertyDefinition ?? {}) as JsonSchemaPropertyDefinition;
    const isRequired = requiredFieldNames.has(propertyName);
    zodShape[propertyName] = convertPropertyToZodSchema(propertyDefinition, isRequired);
  }

  if (inputSchema.additionalProperties === false) {
    return z.strictObject(zodShape);
  }
  if (inputSchema.additionalProperties === true) {
    return z.looseObject(zodShape);
  }
  return z.object(zodShape);
}
